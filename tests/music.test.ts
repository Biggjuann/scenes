// Phase 3 checks on real audio: ingest normalizes three tracks of very
// different loudness to within 0.5 LU of -16 LUFS, and the tracklist's start
// times match where each track actually starts in a rendered file.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "node:path";
import { runOk } from "@/lib/ffmpeg";
import { probe } from "@/lib/media/probe";
import { ingestAudioFile } from "@/lib/media/ingest";
import { singleLoopArgs } from "@/lib/media/loop";
import { renderArgs, buildPlaylist, writeConcatList, tracklistText } from "@/lib/media/render";
import { measureLoudness } from "@/lib/media/audio";
import { tempDir, testClip } from "./helpers";

let dir: string;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ dir, cleanup } = await tempDir("music")));
afterAll(async () => cleanup());

/** A steady tone track (sine plus a little pink noise) at a chosen gain, in a chosen container. */
async function toneTrack(path: string, o: { seconds: number; freq: number; gainDb: number; codec: string[] }) {
  await runOk("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", `sine=f=${o.freq}:d=${o.seconds}:sample_rate=44100`,
    "-f", "lavfi", "-i", `anoisesrc=color=pink:d=${o.seconds}:a=0.05:seed=3:sample_rate=44100`,
    "-filter_complex", `[0:a][1:a]amix=inputs=2:normalize=0,volume=${o.gainDb}dB`,
    "-ac", "1", ...o.codec, "-y", path,
  ]);
}

describe("track ingest", () => {
  it("PHASE 3 CHECK: tracks at about -48, -30 and -22 LUFS all land within 0.5 LU of -16", async () => {
    const inputs = [
      { gain: -36, file: "quiet.mp3", codec: ["-c:a", "libmp3lame", "-b:a", "192k"] },
      { gain: -18, file: "mid.wav", codec: ["-c:a", "pcm_s16le"] },
      { gain: -10, file: "loud.ogg", codec: ["-c:a", "libvorbis"] },
    ];
    const seen: number[] = [];
    for (const [i, t] of inputs.entries()) {
      const src = join(dir, t.file);
      await toneTrack(src, { seconds: 40, freq: 220 * (i + 1), gainDb: t.gain, codec: t.codec });
      const out = join(dir, `ingested${i}.flac`);
      const r = await ingestAudioFile(src, out);
      seen.push(r.inputLufs);
      expect(Math.abs(r.outputLufs - -16)).toBeLessThanOrEqual(0.5);
      expect(r.original.channels).toBe(1);
      const p = await probe(out);
      expect(p.audio).toMatchObject({ codec: "flac", channels: 2, sampleRate: 48000 });
      expect(p.audio!.durationS).toBeCloseTo(40, 1);
      // Fades: the first 50 ms and the last 50 ms are much quieter than the body.
      const vol = async (args: string[]) => {
        const { stderr } = await runOk("ffmpeg", ["-hide_banner", ...args, "-i", out, "-af", "volumedetect", "-f", "null", "-"]);
        return Number(/mean_volume: (-?[\d.]+) dB/.exec(stderr)![1]);
      };
      const body = await vol(["-ss", "10", "-t", "5"]);
      expect(await vol(["-t", "0.05"])).toBeLessThan(body - 15);
      expect(await vol(["-ss", "39.95"])).toBeLessThan(body - 15);
    }
    // The inputs really were spread out, roughly -48 / -30 / -22 LUFS.
    expect(Math.max(...seen) - Math.min(...seen)).toBeGreaterThan(20);
  });

  it("rejects a file with no audio", async () => {
    const v = join(dir, "video-only.mp4");
    await testClip(v, { seconds: 6, fps: 30 });
    await expect(ingestAudioFile(v, join(dir, "x.flac"))).rejects.toThrow(/no audio/);
  });
});

describe("render with music", () => {
  it("PHASE 3 CHECK: tracklist start times match where each track starts in the rendered audio", async () => {
    const clip = join(dir, "src.mp4");
    await testClip(clip, { seconds: 8, fps: 30 });
    const loop = join(dir, "loop.mp4");
    await runOk("ffmpeg", singleLoopArgs({ input: clip, durationS: 8, crossfadeS: 1, fpsRational: "30/1", fps: 30, maxrate: "6M", out: loop }).args);

    // Three ingested tracks of different lengths, so boundaries fall at uneven times.
    const tracks = [];
    for (const [i, secs] of [23, 31, 17].entries()) {
      const src = join(dir, `t${i}.wav`);
      await toneTrack(src, { seconds: secs, freq: 300 + i * 150, gainDb: -20, codec: ["-c:a", "pcm_s16le"] });
      const out = join(dir, `t${i}.flac`);
      const r = await ingestAudioFile(src, out);
      tracks.push({ id: `t${i}`, path: out, durationS: r.durationS, title: `Tone ${i}`, composer: "Test", performer: "ffmpeg", recordingYear: 2026, sourceUrl: "https://example.org" });
    }
    const T = 150;
    const order = buildPlaylist(tracks, T, (() => { let x = 7; return () => ((x = (x * 48271) % 2147483647) / 2147483647); })());
    const list = join(dir, "playlist.txt");
    await writeConcatList(list, order.map((t) => t.path));
    const out = join(dir, "render.mp4");
    await runOk("ffmpeg", renderArgs({ loop, lengthS: T, out, playlist: list, musicVol: 1 }));
    expect((await probe(out)).audio!.durationS).toBeCloseTo(T, 1);

    // Each boundary is a fade-out meeting a fade-in: a brief dip to near silence.
    const { stderr } = await runOk("ffmpeg", [
      "-hide_banner", "-i", out, "-vn", "-af", "silencedetect=noise=-45dB:d=0.004", "-f", "null", "-",
    ]);
    const dips = [...stderr.matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)].map(
      (m) => Number(m[1]) - Number(m[2]) / 2,
    );

    const txt = tracklistText(order, T);
    const starts = txt.trim().split("\n").map((l) => {
      const [h, m, s] = l.slice(0, 8).split(":").map(Number);
      return h * 3600 + m * 60 + s;
    });
    expect(starts[0]).toBe(0);
    // Every listed start after the first has a dip within a second of it.
    let t = 0;
    for (let i = 1; i < starts.length; i++) {
      t += order[i - 1].durationS;
      expect(starts[i]).toBe(Math.floor(t));
      const nearest = Math.min(...dips.map((d) => Math.abs(d - t)));
      expect(nearest).toBeLessThan(0.1);
    }
    // And there are no unexplained dips in the middle of tracks.
    const boundaries = order.slice(0, -1).reduce<number[]>((acc, x) => [...acc, (acc.at(-1) ?? 0) + x.durationS], []);
    for (const d of dips) {
      if (d < 1 || d > T - 6) continue; // the first fade in and the final 5 s fade out
      expect(Math.min(...boundaries.map((b) => Math.abs(b - d)))).toBeLessThan(0.1);
    }
  });

  it("credits ambience once at the end of the tracklist", () => {
    const txt = tracklistText(
      [{ title: "A", composer: "C", performer: "P", recordingYear: 1925, sourceUrl: "https://x", durationS: 3700 }],
      7200,
      { title: "Rain", performer: "Me", sourceUrl: "https://y" },
    );
    expect(txt).toBe("00:00:00  A | C | P | 1925 | https://x\n\nAmbience throughout: Rain | - | Me | - | https://y\n");
  });

  it("one chosen track repeats; a theme never plays the same track twice in a row", () => {
    const one = buildPlaylist([{ id: "a", durationS: 200 }], 3600);
    expect(one).toHaveLength(18);
    const many = buildPlaylist(
      ["a", "b", "c", "d"].map((id) => ({ id, durationS: 180 })),
      43200,
    );
    for (let i = 1; i < many.length; i++) expect(many[i].id).not.toBe(many[i - 1].id);
    expect(many.reduce((s, t) => s + t.durationS, 0)).toBeGreaterThanOrEqual(43200);
  });
});

describe("measureLoudness", () => {
  it("is what ingest uses to report output loudness", async () => {
    const m = await measureLoudness(join(dir, "ingested0.flac"));
    expect(Math.abs(Number(m.input_i) + 16)).toBeLessThanOrEqual(0.5);
  });
});
