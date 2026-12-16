import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { runOk } from "@/lib/ffmpeg";

// Step 2: seam check. Compare the last frame with the first, then compare
// that with ordinary neighbouring frames. Score = seam SSIM / median SSIM of
// ten random consecutive pairs. Under 0.85 is flagged.

export const SEAM_FLAG_BELOW = 0.85;

export function ssimArgs(a: string, b: string) {
  return ["-hide_banner", "-i", a, "-i", b, "-lavfi", "ssim", "-f", "null", "-"];
}

export async function ssim(a: string, b: string): Promise<number> {
  const { stderr } = await runOk("ffmpeg", ssimArgs(a, b));
  const m = /All:([0-9.]+)/.exec(stderr);
  if (!m) throw new Error("ssim: no All: value in ffmpeg output");
  return Number(m[1]);
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Pick `count` distinct k in [0, frames-2] for pairs (k, k+1). Deterministic with a seed. */
export function samplePairs(frames: number, count = 10, seed = Date.now()) {
  let x = seed % 2147483647 || 1;
  const rand = () => (x = (x * 48271) % 2147483647) / 2147483647;
  const max = frames - 2;
  const out = new Set<number>();
  if (max < 1) return [];
  while (out.size < Math.min(count, max)) out.add(Math.floor(rand() * max));
  return [...out].sort((a, b) => a - b);
}

/**
 * Extracts every frame we need in one decode pass (first, last and the ten
 * pairs), then runs ssim on the stills. Same comparison as the spec's
 * select/ssim commands, without decoding the file twenty-two times.
 */
export async function seamScore(loopPath: string, frames: number, workDir: string, seed?: number) {
  const pairs = samplePairs(frames, 10, seed);
  const wanted = [...new Set([0, frames - 1, ...pairs.flatMap((k) => [k, k + 1])])].sort((a, b) => a - b);
  const expr = wanted.map((n) => `eq(n\\,${n})`).join("+");
  await runOk("ffmpeg", [
    "-hide_banner", "-i", loopPath,
    "-vf", `select='${expr}'`, "-fps_mode", "passthrough",
    "-y", join(workDir, "f_%05d.png"),
  ]);
  const files = (await readdir(workDir)).filter((f) => /^f_\d+\.png$/.test(f)).sort();
  if (files.length !== wanted.length) {
    throw new Error(`seam check: extracted ${files.length} frames, expected ${wanted.length}`);
  }
  const pathOf = new Map(wanted.map((n, i) => [n, join(workDir, files[i])]));
  const seam = await ssim(pathOf.get(frames - 1)!, pathOf.get(0)!);
  const neighbours: number[] = [];
  for (const k of pairs) neighbours.push(await ssim(pathOf.get(k)!, pathOf.get(k + 1)!));
  const typical = median(neighbours);
  const score = typical > 0 ? seam / typical : 0;
  return { score, seamSsim: seam, typicalSsim: typical, flagged: score < SEAM_FLAG_BELOW };
}
