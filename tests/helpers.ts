import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runOk } from "@/lib/ffmpeg";

export async function tempDir(label: string) {
  const dir = await mkdtemp(join(tmpdir(), `scenes-${label}-`));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** A testsrc2 clip. testsrc2 drifts continuously, so its raw seam is a hard case. */
export async function testClip(path: string, o: { seconds: number; fps: number; size?: string; audio?: boolean }) {
  await runOk("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `testsrc2=s=${o.size ?? "640x360"}:r=${o.fps}:d=${o.seconds}`,
    ...(o.audio ? ["-f", "lavfi", "-i", `sine=f=440:d=${o.seconds}`, "-c:a", "aac", "-shortest"] : []),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", path,
  ]);
}

/** Pink noise at a given gain, as a stand-in music track. */
export async function noiseTrack(path: string, o: { seconds: number; gainDb: number }) {
  await runOk("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `anoisesrc=color=pink:d=${o.seconds}:a=0.5:seed=7`,
    "-af", `volume=${o.gainDb}dB`, "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "192k", "-y", path,
  ]);
}
