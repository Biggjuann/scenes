import { nanoid } from "nanoid";
import { getPool, ready } from "@/lib/db";
import { storageMode, putBuffer, getBuffer, deleteObject } from "@/lib/storage";
import { ffmpegVersion } from "@/lib/ffmpeg";
import { scratchSpace, SCRATCH_DIR } from "@/lib/scratch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Check = { ok: boolean; ms: number; error?: string; [k: string]: unknown };

async function check(fn: () => Promise<Record<string, unknown> | void>, timeoutMs = 8000): Promise<Check> {
  const t0 = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const extra = await Promise.race([
      fn(),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs))),
    ]);
    return { ok: true, ms: Date.now() - t0, ...(extra ?? {}) };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

// Public: no login needed. Reports only health, never data.
export async function GET() {
  const [database, bucket, ffmpeg, scratch] = await Promise.all([
    check(async () => {
      await ready();
      await getPool().query("SELECT 1");
    }),
    check(async () => {
      const key = `${process.env.S3_KEY_PREFIX ?? "scenes/"}health/${nanoid(10)}.txt`;
      const body = Buffer.from(`health ${Date.now()}`);
      await putBuffer(body, key);
      try {
        const back = await getBuffer(key);
        if (!back.equals(body)) throw new Error("read back different bytes");
      } finally {
        await deleteObject(key);
      }
      return { mode: storageMode, read: true, write: true };
    }),
    check(async () => ({ version: await ffmpegVersion() })),
    check(async () => {
      const s = await scratchSpace();
      return {
        dir: SCRATCH_DIR,
        freeBytes: s.freeBytes,
        freeGB: +(s.freeBytes / 1e9).toFixed(2),
        totalGB: +(s.totalBytes / 1e9).toFixed(2),
      };
    }),
  ]);

  const ok = database.ok && bucket.ok && ffmpeg.ok && scratch.ok;
  return Response.json(
    {
      ok,
      ts: Date.now(),
      checks: { database, bucket, ffmpeg, scratch },
      config: {
        passwordGate: !!process.env.APP_PASSWORD,
        hasSessionSecret: (process.env.SESSION_SECRET ?? "").length >= 32,
        hasFal: !!process.env.FAL_KEY,
        mockProviders: process.env.USE_MOCK_PROVIDERS === "1" || !process.env.FAL_KEY,
      },
    },
    // Always 200 so a misconfigured bucket doesn't block a deploy you need
    // in order to see this report. Read `ok` for the verdict.
    { headers: { "Cache-Control": "no-store" } },
  );
}
