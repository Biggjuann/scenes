import { runOk } from "@/lib/ffmpeg";

export type Probe = {
  durationS: number;
  bytes: number;
  formatName: string;
  video?: {
    codec: string;
    width: number;
    height: number;
    /** Rational frame rate as ffprobe gives it, e.g. "30000/1001". Use this in filters. */
    fpsRational: string;
    fps: number;
    durationS: number;
    nbFrames?: number;
  };
  audio?: { codec: string; channels: number; sampleRate: number; durationS: number };
};

function rational(r: string | undefined): number {
  if (!r) return 0;
  const [a, b] = r.split("/").map(Number);
  return b ? a / b : a;
}

export async function probe(path: string): Promise<Probe> {
  const { stdout } = await runOk("ffprobe", [
    "-v", "error",
    "-show_entries",
    "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,channels,sample_rate,duration:format=duration,size,format_name",
    "-of", "json",
    path,
  ]);
  const j = JSON.parse(stdout) as {
    streams?: Record<string, string | number | undefined>[];
    format?: { duration?: string; size?: string; format_name?: string };
  };
  const formatDur = Number(j.format?.duration ?? 0);
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  const out: Probe = {
    durationS: formatDur,
    bytes: Number(j.format?.size ?? 0),
    formatName: j.format?.format_name ?? "",
  };
  if (v) {
    // Prefer r_frame_rate; fall back to avg when r is a timebase artefact (e.g. 90000/1).
    let fr = String(v.r_frame_rate ?? "0/0");
    if (rational(fr) > 240 || rational(fr) <= 0) fr = String(v.avg_frame_rate ?? fr);
    out.video = {
      codec: String(v.codec_name),
      width: Number(v.width),
      height: Number(v.height),
      fpsRational: fr,
      fps: rational(fr),
      durationS: Number(v.duration ?? formatDur),
      nbFrames: v.nb_frames ? Number(v.nb_frames) : undefined,
    };
  }
  if (a) {
    out.audio = {
      codec: String(a.codec_name),
      channels: Number(a.channels),
      sampleRate: Number(a.sample_rate),
      durationS: Number(a.duration ?? formatDur),
    };
  }
  return out;
}

/** Exact decoded frame count (ffprobe -count_frames). Decodes the file: use on loop masters, not renders. */
export async function countFrames(path: string): Promise<number> {
  const { stdout } = await runOk("ffprobe", [
    "-v", "error", "-count_frames", "-select_streams", "v:0",
    "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", path,
  ]);
  return Number(stdout.trim());
}

/** Exact video packet count without decoding. Fast enough for a 12-hour render. */
export async function countPackets(path: string, stream = "v:0"): Promise<number> {
  const { stdout } = await runOk("ffprobe", [
    "-v", "error", "-count_packets", "-select_streams", stream,
    "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", path,
  ]);
  return Number(stdout.trim());
}
