import { writeFile } from "node:fs/promises";

// Step 4 and 5: playlist and final render. The video is repeated by stream
// copy and only the audio is encoded, so a 10-hour file takes minutes.

export const MIN_LENGTH_S = 30 * 60;
export const MAX_LENGTH_S = 12 * 60 * 60;
export const AUDIO_BYTES_PER_S = 24000; // 192 kbps AAC

/** bytes = loop_bytes x (T / loop_seconds) + 24000 x T */
export function estimateRenderBytes(loopBytes: number, loopSeconds: number, lengthS: number) {
  return Math.round(loopBytes * (lengthS / loopSeconds) + AUDIO_BYTES_PER_S * lengthS);
}

/** Concat-demuxer list. Paths are single-quoted with ffmpeg's escaping. */
export function concatList(paths: string[]) {
  return paths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n";
}

export async function writeConcatList(path: string, files: string[]) {
  await writeFile(path, concatList(files));
}

/**
 * Shuffle the chosen tracks, repeat the set until the total reaches the
 * render length, and never play the same track twice in a row.
 */
export function buildPlaylist<T extends { id: string; durationS: number }>(
  tracks: T[],
  lengthS: number,
  rand: () => number = Math.random,
): T[] {
  if (tracks.length === 0) return [];
  if (tracks.some((t) => !(t.durationS > 0))) throw new Error("every track needs a duration");
  const shuffle = (xs: T[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const out: T[] = [];
  let total = 0;
  while (total < lengthS) {
    let round = shuffle(tracks);
    // Avoid a back-to-back repeat across the boundary between rounds.
    if (tracks.length > 1 && out.length && round[0].id === out[out.length - 1].id) {
      round = [...round.slice(1), round[0]];
    }
    for (const t of round) {
      out.push(t);
      total += t.durationS;
      if (total >= lengthS) break;
    }
  }
  return out;
}

export function renderArgs(o: {
  loop: string;
  lengthS: number;
  out: string;
  playlist?: string; // concat list of normalized tracks
  ambience?: string; // normalized ambience file, looped
  musicVol?: number;
  ambienceVol?: number;
}): string[] {
  const T = o.lengthS;
  const FADE = Math.max(0, T - 5);
  const fade = `afade=t=out:st=${FADE}:d=5`;
  const args = ["-hide_banner", "-stream_loop", "-1", "-i", o.loop];
  let filter: string | null = null;

  if (o.playlist && o.ambience) {
    args.push("-f", "concat", "-safe", "0", "-i", o.playlist, "-stream_loop", "-1", "-i", o.ambience);
    filter =
      `[1:a]volume=${o.musicVol ?? 1}[m];[2:a]volume=${o.ambienceVol ?? 1}[amb];` +
      `[m][amb]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,${fade}[a]`;
  } else if (o.playlist) {
    args.push("-f", "concat", "-safe", "0", "-i", o.playlist);
    filter = `[1:a]volume=${o.musicVol ?? 1},${fade}[a]`;
  } else if (o.ambience) {
    args.push("-stream_loop", "-1", "-i", o.ambience);
    filter = `[1:a]volume=${o.ambienceVol ?? 1},${fade}[a]`;
  } else {
    // Neither: a silent track so the file still has audio.
    args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
  }

  if (filter) args.push("-filter_complex", filter, "-map", "0:v", "-map", "[a]");
  else args.push("-map", "0:v", "-map", "1:a");

  args.push(
    "-c:v", "copy",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-t", String(T),
    "-movflags", "+faststart",
    "-progress", "pipe:1", "-nostats",
    "-y", o.out,
  );
  return args;
}

function hms(s: number) {
  const t = Math.floor(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, "0")).join(":");
}

type Credit = {
  title: string;
  composer?: string | null;
  performer?: string | null;
  recordingYear?: number | null;
  sourceUrl?: string | null;
};

function creditFields(e: Credit) {
  return [e.title, e.composer, e.performer, e.recordingYear ? String(e.recordingYear) : null, e.sourceUrl]
    .map((f) => (f ?? "").trim())
    .map((f) => f || "-")
    .join(" | ");
}

/**
 * One line per track: start time as HH:MM:SS, then title, composer,
 * performer, recording year and source URL. Start times are the running sum
 * of track durations. Ambience, if any, is credited once at the end.
 */
export function tracklistText(entries: (Credit & { durationS: number })[], lengthS: number, ambience?: Credit | null) {
  const lines: string[] = [];
  let t = 0;
  for (const e of entries) {
    if (t >= lengthS) break;
    lines.push(`${hms(t)}  ${creditFields(e)}`);
    t += e.durationS;
  }
  if (ambience) {
    if (lines.length) lines.push("");
    lines.push(`Ambience throughout: ${creditFields(ambience)}`);
  }
  return lines.join("\n") + "\n";
}
