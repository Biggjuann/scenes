import "server-only";
import type { Job, JobKind } from "@/lib/db/schema";

export type JobContext = {
  job: Job;
  /** Report progress 0-100 and a short step label. Writes are throttled. */
  update: (progress: number, step: string) => void;
  signal: AbortSignal;
};

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;

// A job kind with no handler stays queued until one exists. Loaded lazily so
// this file stays import-cycle free.
export async function loadHandlers(): Promise<Partial<Record<JobKind, JobHandler>>> {
  const [{ loopJob }, { renderJob }, { ingestJob }] = await Promise.all([
    import("./loopJob"),
    import("./renderJob"),
    import("./ingestJob"),
  ]);
  return { loop: loopJob, render: renderJob, ingest: ingestJob };
}
