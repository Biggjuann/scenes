import "server-only";
import { mkdir, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";
import { nanoid } from "nanoid";

// Working files for loop builds and renders. Never durable: wiped on boot,
// and every job cleans up its own directory.

export const SCRATCH_DIR = resolve(process.env.SCRATCH_DIR ?? "/tmp/loops");

export async function wipeScratch() {
  await rm(SCRATCH_DIR, { recursive: true, force: true });
  await mkdir(SCRATCH_DIR, { recursive: true });
}

/** A fresh working directory. Call cleanup() in a finally block. */
export async function workDir(label: string) {
  const dir = join(SCRATCH_DIR, `${label}-${nanoid(8)}`);
  await mkdir(dir, { recursive: true });
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export async function scratchSpace() {
  await mkdir(SCRATCH_DIR, { recursive: true });
  const s = await statfs(SCRATCH_DIR);
  return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
}
