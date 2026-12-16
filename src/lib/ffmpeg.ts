import "server-only";
import { spawn } from "node:child_process";

// System ffmpeg and ffprobe, spawned directly so long commands and their
// -progress output stay under our control.

export type RunResult = { code: number; stdout: string; stderr: string };

export function run(
  bin: "ffmpeg" | "ffprobe",
  args: string[],
  opts: {
    cwd?: string;
    signal?: AbortSignal;
    onStderr?: (chunk: string) => void;
    onStdout?: (chunk: string) => void;
  } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: opts.cwd, signal: opts.signal, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => {
      const s = String(d);
      if (opts.onStdout) opts.onStdout(s);
      else stdout += s;
    });
    p.stderr.on("data", (d) => {
      const s = String(d);
      // Keep the tail only; ffmpeg can be chatty over a 10-hour render.
      stderr = (stderr + s).slice(-64 * 1024);
      opts.onStderr?.(s);
    });
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** Like run(), but throws with the stderr tail when the exit code is non-zero. */
export async function runOk(bin: "ffmpeg" | "ffprobe", args: string[], opts?: Parameters<typeof run>[2]) {
  const r = await run(bin, args, opts);
  if (r.code !== 0) {
    throw new Error(`${bin} exited ${r.code}: ${r.stderr.trim().split("\n").slice(-6).join(" | ")}`);
  }
  return r;
}

let _version: Promise<string> | null = null;
export function ffmpegVersion(): Promise<string> {
  _version ??= run("ffmpeg", ["-hide_banner", "-version"])
    .then((r) => r.stdout.split("\n")[0]?.replace(/^ffmpeg version /, "").split(" ")[0] ?? "unknown")
    .catch((e) => {
      _version = null;
      throw e;
    });
  return _version;
}
