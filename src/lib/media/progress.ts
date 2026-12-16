// Parses ffmpeg's `-progress pipe:1` output: blocks of key=value lines.
// Progress is out_time_us over the target length; progress=end marks completion.

export function progressParser(totalSeconds: number, onProgress: (fraction: number, done: boolean) => void) {
  let buf = "";
  return (chunk: string) => {
    buf += chunk;
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const eq = line.indexOf("=");
      if (eq < 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      if (k === "out_time_us" || k === "out_time_ms") {
        // out_time_ms is also microseconds, despite its name.
        const us = Number(v);
        if (Number.isFinite(us) && us >= 0 && totalSeconds > 0) {
          onProgress(Math.min(1, us / (totalSeconds * 1e6)), false);
        }
      } else if (k === "progress" && v === "end") {
        onProgress(1, true);
      }
    }
  };
}
