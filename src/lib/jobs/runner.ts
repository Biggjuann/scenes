import "server-only";
import { getPool, ready } from "@/lib/db";
import type { Job, JobKind } from "@/lib/db/schema";
import { wipeScratch } from "@/lib/scratch";
import { loadHandlers, type JobHandler } from "./handlers";

// One loop inside the web service. It claims queued jobs from Postgres and
// runs at most three generation jobs and one render at a time. Railway runs
// a single replica, so in-process limits are the real limits.

export const MAX_ATTEMPTS = 3;
const POLL_MS = 1500;

const LANES: { name: string; kinds: JobKind[]; limit: number }[] = [
  { name: "render", kinds: ["render"], limit: 1 },
  { name: "generation", kinds: ["still", "clip", "loop", "ingest"], limit: 3 },
];

let handlers: Partial<Record<JobKind, JobHandler>> = {};

// Next can load this module more than once (instrumentation and each route
// bundle get their own copy). All state, including the scheduler, lives on
// globalThis so every copy drives the one loop started at boot.
type RunnerState = {
  started: boolean;
  wake?: () => void;
  running: Map<string, AbortController>;
  laneCounts: Map<string, number>;
  timer?: ReturnType<typeof setTimeout>;
};

// Survives dev hot reloads so we never start two loops.
const g = globalThis as unknown as { __scenesRunner?: RunnerState };
const state: RunnerState = (g.__scenesRunner ??= {
  started: false,
  running: new Map(),
  laneCounts: new Map(),
});

function rowToJob(r: Record<string, unknown>): Job {
  return {
    id: r.id as string,
    kind: r.kind as JobKind,
    status: r.status as Job["status"],
    progress: r.progress as number,
    step: (r.step as string) ?? null,
    input: (r.input as Record<string, unknown>) ?? null,
    output: (r.output as Record<string, unknown>) ?? null,
    error: (r.error as string) ?? null,
    attempts: r.attempts as number,
    startedAt: r.started_at == null ? null : Number(r.started_at),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

/**
 * On boot: anything left `running` was killed by a redeploy. Put it back in
 * the queue unless it has already used its attempts.
 */
export async function recoverInterruptedJobs() {
  const pool = getPool();
  const failed = await pool.query(
    `UPDATE jobs SET status='error',
       error=COALESCE(error, '') || 'interrupted ' || attempts || ' times; gave up',
       updated_at=extract(epoch from now())::bigint
     WHERE status='running' AND attempts >= $1 RETURNING id`,
    [MAX_ATTEMPTS],
  );
  const requeued = await pool.query(
    `UPDATE jobs SET status='queued', step='requeued after restart', updated_at=extract(epoch from now())::bigint
     WHERE status='running' RETURNING id`,
  );
  return { requeued: requeued.rowCount ?? 0, failed: failed.rowCount ?? 0 };
}

async function claim(kinds: JobKind[]): Promise<Job | null> {
  const { rows } = await getPool().query(
    `UPDATE jobs SET status='running', attempts=attempts+1, error=NULL,
       started_at=extract(epoch from now())::bigint, updated_at=extract(epoch from now())::bigint
     WHERE id = (
       SELECT id FROM jobs WHERE status='queued' AND kind = ANY($1)
       ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     ) RETURNING *`,
    [kinds],
  );
  return rows[0] ? rowToJob(rows[0]) : null;
}

async function finish(id: string, patch: { status: "done" | "error"; output?: unknown; error?: string }) {
  await getPool().query(
    `UPDATE jobs SET status=$2, output=COALESCE($3, output), error=$4,
       progress=CASE WHEN $2='done' THEN 100 ELSE progress END,
       step=CASE WHEN $2='done' THEN 'done' ELSE step END,
       updated_at=extract(epoch from now())::bigint
     WHERE id=$1`,
    [id, patch.status, patch.output == null ? null : JSON.stringify(patch.output), patch.error ?? null],
  );
}

function progressWriter(id: string) {
  let last = 0;
  let pending: { p: number; step: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    const { p, step } = pending;
    pending = null;
    last = Date.now();
    void getPool()
      .query(
        `UPDATE jobs SET progress=$2, step=$3, updated_at=extract(epoch from now())::bigint WHERE id=$1 AND status='running'`,
        [id, Math.max(0, Math.min(99, Math.round(p))), step],
      )
      .catch((e) => console.warn("progress write failed", id, e));
  };
  return (p: number, step: string) => {
    pending = { p, step };
    if (timer) return;
    timer = setTimeout(flush, Math.max(0, 1000 - (Date.now() - last)));
  };
}

async function execute(job: Job, lane: string) {
  const handler = handlers[job.kind];
  const ac = new AbortController();
  state.running.set(job.id, ac);
  try {
    if (!handler) throw new Error(`no handler for job kind "${job.kind}"`);
    const output = await handler({ job, update: progressWriter(job.id), signal: ac.signal });
    await finish(job.id, { status: "done", output: output ?? {} });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`job ${job.id} (${job.kind}) failed:`, msg);
    await finish(job.id, { status: "error", error: msg }).catch(() => {});
  } finally {
    state.running.delete(job.id);
    state.laneCounts.set(lane, (state.laneCounts.get(lane) ?? 1) - 1);
    schedule(0);
  }
}

async function tick() {
  for (const lane of LANES) {
    const kinds = lane.kinds.filter((k) => handlers[k]);
    if (kinds.length === 0) continue;
    while ((state.laneCounts.get(lane.name) ?? 0) < lane.limit) {
      const job = await claim(kinds);
      if (!job) break;
      state.laneCounts.set(lane.name, (state.laneCounts.get(lane.name) ?? 0) + 1);
      void execute(job, lane.name);
    }
  }
}

function schedule(ms: number) {
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    state.timer = undefined;
    try {
      await tick();
    } catch (e) {
      console.error("job runner tick failed:", e instanceof Error ? e.message : e);
    }
    schedule(POLL_MS);
  }, ms);
}

/** Abort a running job (its handler sees signal.aborted). Returns false if it isn't running here. */
export function cancelRunningJob(id: string) {
  const ac = state.running.get(id);
  if (!ac) return false;
  ac.abort();
  return true;
}

/** Nudge the runner right after queueing work, instead of waiting for the next poll. */
export function wakeRunner() {
  state.wake?.();
}

export async function startRunner() {
  if (state.started) return;
  state.started = true;
  handlers = await loadHandlers();
  await wipeScratch();
  // Postgres may not be reachable yet on a cold start; keep trying.
  for (let i = 0; ; i++) {
    try {
      await ready();
      const r = await recoverInterruptedJobs();
      if (r.requeued || r.failed) console.log(`job runner: requeued ${r.requeued}, gave up on ${r.failed}`);
      break;
    } catch (e) {
      const wait = Math.min(30_000, 1000 * 2 ** i);
      console.error(`job runner: database not ready (${e instanceof Error ? e.message : e}); retrying in ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  console.log("job runner: started");
  state.wake = () => schedule(0);
  schedule(0);
}
