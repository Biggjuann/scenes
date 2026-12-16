// Loop-master commands from the build spec. Pure argument builders, so tests
// can run exactly what the app runs.

/** Seconds as a short decimal string for filter graphs. */
export function sec(n: number) {
  return Number(n.toFixed(6)).toString();
}

/** "6M" -> "12M": the bufsize that goes with a maxrate. */
export function doubleRate(rate: string) {
  const m = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(rate.trim());
  if (!m) throw new Error(`bad bitrate "${rate}"`);
  return `${Number(m[1]) * 2}${m[2]}`;
}

export function gopFor(fps: number) {
  return Math.max(1, Math.round(2 * fps));
}

// Scale-to-cover then crop, so a non-16:9 upload fills the frame instead of
// stretching. For 16:9 input this is the same as scale=1920:1080.
function normalize(fpsRational: string, settb: boolean) {
  return (
    `fps=${fpsRational},scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,` +
    `crop=1920:1080,setsar=1,format=yuv420p${settb ? ",settb=AVTB" : ""}`
  );
}

function encodeArgs(fps: number, maxrate: string, out: string) {
  const gop = String(gopFor(fps));
  return [
    "-an",
    "-c:v", "libx264", "-preset", "slow", "-crf", "19",
    "-maxrate", maxrate, "-bufsize", doubleRate(maxrate),
    // Fixed GOP and no B-frames: with B-frames the looped file came out two frames long.
    "-g", gop, "-keyint_min", gop, "-sc_threshold", "0", "-bf", "0",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    "-progress", "pipe:1", "-nostats",
    "-y", out,
  ];
}

export type LoopPlan = { args: string[]; loopSeconds: number; expectedFrames: number };

/**
 * Step 1: one clip of D seconds becomes a loop of D - X seconds by
 * crossfading its last X seconds into its first X seconds.
 */
export function singleLoopArgs(o: {
  input: string;
  durationS: number;
  crossfadeS: number;
  fpsRational: string;
  fps: number;
  maxrate: string;
  out: string;
}): LoopPlan {
  const D = o.durationS;
  const X = o.crossfadeS;
  if (X <= 0) throw new Error("crossfade must be positive");
  if (X > D / 4) throw new Error(`crossfade ${X}s is more than a quarter of the ${sec(D)}s clip`);
  const TAIL = D - X;
  const graph =
    `[0:v]${normalize(o.fpsRational, false)},split=3[a][b][c];` +
    `[a]trim=start=${sec(TAIL)}:end=${sec(D)},setpts=PTS-STARTPTS[tail];` +
    `[b]trim=start=0:end=${sec(X)},setpts=PTS-STARTPTS[head];` +
    `[c]trim=start=${sec(X)}:end=${sec(TAIL)},setpts=PTS-STARTPTS[mid];` +
    `[tail][head]xfade=transition=fade:duration=${sec(X)}:offset=0[blend];` +
    `[blend][mid]concat=n=2:v=1:a=0[v]`;
  const loopSeconds = D - X;
  return {
    args: ["-hide_banner", "-i", o.input, "-filter_complex", graph, "-map", "[v]", ...encodeArgs(o.fps, o.maxrate, o.out)],
    loopSeconds,
    expectedFrames: Math.round(loopSeconds * o.fps),
  };
}

/**
 * Step C: N clips joined with 0.5 s crossfades, then the end crossfaded into
 * the start. The offset of join k is the sum of the first k durations minus
 * k x 0.5; the loop is the sum of all durations minus N x 0.5. Use probed
 * durations and the first clip's probed frame rate for every clip.
 */
export function joinLoopArgs(o: {
  inputs: { path: string; durationS: number }[];
  fpsRational: string;
  fps: number;
  maxrate: string;
  out: string;
  crossfadeS?: number;
}): LoopPlan {
  const X = o.crossfadeS ?? 0.5;
  const n = o.inputs.length;
  if (n < 2) throw new Error("joinLoopArgs needs at least two clips; use singleLoopArgs for one");
  for (const c of o.inputs) {
    if (X > c.durationS / 4) throw new Error(`crossfade ${X}s is more than a quarter of a ${sec(c.durationS)}s clip`);
  }
  const N1 = normalize(o.fpsRational, true);
  const parts: string[] = o.inputs.map((_, i) => `[${i}:v]${N1}[s${i}]`);
  let prev = "s0";
  let joinedLen = o.inputs[0].durationS;
  for (let k = 1; k < n; k++) {
    const offset = joinedLen - X; // = sum of first k durations - k*X
    const label = k === n - 1 ? "joined" : `j${k}`;
    parts.push(`[${prev}][s${k}]xfade=transition=fade:duration=${sec(X)}:offset=${sec(offset)}[${label}]`);
    prev = label;
    joinedLen += o.inputs[k].durationS - X;
  }
  const L = joinedLen;
  parts.push(
    `[joined]split=3[a][b][c]`,
    `[a]trim=start=${sec(L - X)}:end=${sec(L)},setpts=PTS-STARTPTS[tail]`,
    `[b]trim=start=0:end=${sec(X)},setpts=PTS-STARTPTS[head]`,
    `[c]trim=start=${sec(X)}:end=${sec(L - X)},setpts=PTS-STARTPTS[mid]`,
    `[tail][head]xfade=transition=fade:duration=${sec(X)}:offset=0[blend]`,
    `[blend][mid]concat=n=2:v=1:a=0[v]`,
  );
  const loopSeconds = L - X;
  return {
    args: [
      "-hide_banner",
      ...o.inputs.flatMap((c) => ["-i", c.path]),
      "-filter_complex", parts.join(";"),
      "-map", "[v]",
      ...encodeArgs(o.fps, o.maxrate, o.out),
    ],
    loopSeconds,
    expectedFrames: Math.round(loopSeconds * o.fps),
  };
}

/** The seam preview: the loop twice in one file, by stream copy. */
export function seamPreviewArgs(loop: string, out: string) {
  return ["-hide_banner", "-stream_loop", "1", "-i", loop, "-c", "copy", "-y", out];
}

/** Default crossfade: 0.5 s with end-frame control, 1.0 s for uploads; never above D/4. */
export function defaultCrossfade(source: "generated" | "upload", durationS: number) {
  const x = source === "generated" ? 0.5 : 1.0;
  return Math.min(x, durationS / 4);
}
