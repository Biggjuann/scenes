import { runOk } from "@/lib/ffmpeg";

// Step 3: track ingest. Measure with loudnorm, then normalize to -16 LUFS
// with the measured values, add a 0.5 s fade in and a 3 s fade out, and
// write 48 kHz stereo FLAC.

export const TARGET = { I: -16, TP: -1.5, LRA: 11 };

export type LoudnormMeasure = {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
};

export function loudnormMeasureArgs(input: string, range?: { start: number; duration: number }) {
  return [
    "-hide_banner", "-nostats",
    ...(range ? ["-ss", String(range.start), "-t", String(range.duration)] : []),
    "-i", input,
    "-af", `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}:print_format=json`,
    "-f", "null", "-",
  ];
}

/** Pull the JSON block loudnorm prints to stderr at the end of pass 1. */
export function parseLoudnormJson(stderr: string): LoudnormMeasure & Record<string, string> {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("loudnorm: no JSON in ffmpeg output");
  const j = JSON.parse(stderr.slice(start, end + 1));
  for (const k of ["input_i", "input_tp", "input_lra", "input_thresh", "target_offset"]) {
    if (!(k in j)) throw new Error(`loudnorm: JSON missing ${k}`);
  }
  return j;
}

export function loudnormApplyArgs(input: string, m: LoudnormMeasure, durationS: number, out: string) {
  const fadeOut = Math.max(0, durationS - 3);
  const af =
    `loudnorm=I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}` +
    `:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}` +
    `:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true` +
    `,afade=t=in:d=0.5,afade=t=out:st=${fadeOut}:d=3`;
  return ["-hide_banner", "-i", input, "-vn", "-af", af, "-ar", "48000", "-ac", "2", "-c:a", "flac", "-y", out];
}

export async function measureLoudness(input: string, range?: { start: number; duration: number }) {
  const { stderr } = await runOk("ffmpeg", loudnormMeasureArgs(input, range));
  return parseLoudnormJson(stderr);
}

/** Two-pass normalize. Returns the measured input loudness. */
export async function normalizeTrack(input: string, durationS: number, out: string) {
  const m = await measureLoudness(input);
  await runOk("ffmpeg", loudnormApplyArgs(input, m, durationS, out));
  return { inputLufs: Number(m.input_i) };
}
