// Runs every ffmpeg command in the build spec on generated test clips, with
// the system ffmpeg, and checks frame counts and durations exactly.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { runOk } from "@/lib/ffmpeg";
import { probe, countFrames, countPackets } from "@/lib/media/probe";
import { singleLoopArgs, joinLoopArgs, seamPreviewArgs, doubleRate } from "@/lib/media/loop";
import { seamScore } from "@/lib/media/seam";
import { renderArgs, estimateRenderBytes, buildPlaylist, writeConcatList, tracklistText } from "@/lib/media/render";
import { normalizeTrack, measureLoudness } from "@/lib/media/audio";
import { progressParser } from "@/lib/media/progress";
import { tempDir, testClip, noiseTrack } from "./helpers";

let dir: string;
let cleanup: () => Promise<void>;
beforeAll(async () => ({ dir, cleanup } = await tempDir("media")));
afterAll(async () => cleanup());

describe("loop master, one clip (Step 1)", () => {
  let loop: string;
  it("an 8 s clip with X = 1.0 becomes a 7 s, 210-frame 1080p loop with a fixed GOP and no audio", async () => {
    const clip = join(dir, "upload.mp4");
    await testClip(clip, { seconds: 8, fps: 30, size: "1280x720", audio: true });
    const p = await probe(clip);
    loop = join(dir, "loop1.mp4");
    const plan = singleLoopArgs({
      input: clip, durationS: p.video!.durationS, crossfadeS: 1.0,
      fpsRational: p.video!.fpsRational, fps: p.video!.fps, maxrate: "6M", out: loop,
    });
    await runOk("ffmpeg", plan.args);
    const out = await probe(loop);
    expect(out.video).toMatchObject({ width: 1920, height: 1080, fps: 30 });
    expect(out.audio).toBeUndefined();
    expect(plan.loopSeconds).toBeCloseTo(7, 6);
    expect(await countFrames(loop)).toBe(210);
    expect(out.video!.durationS).toBeCloseTo(7, 2);
  });

  it("the seam preview is the loop twice, by stream copy", async () => {
    const seam = join(dir, "seam1.mp4");
    await runOk("ffmpeg", seamPreviewArgs(loop, seam));
    expect(await countFrames(seam)).toBe(420);
  });

  it("scores the seam and a crossfaded seam beats the raw cut", async () => {
    const { dir: w, cleanup: c } = await tempDir("seam");
    try {
      const s = await seamScore(loop, 210, w, 42);
      expect(s.typicalSsim).toBeGreaterThan(0.5);
      expect(s.score).toBeGreaterThan(0);
      // The raw clip, unlooped: last frame against first frame.
      const raw = join(dir, "raw1080.mp4");
      await runOk("ffmpeg", ["-hide_banner", "-i", join(dir, "upload.mp4"), "-vf", "scale=1920:1080", "-an", "-c:v", "libx264", "-bf", "0", "-y", raw]);
      const { dir: w2, cleanup: c2 } = await tempDir("seamraw");
      const rawScore = await seamScore(raw, await countFrames(raw), w2, 42);
      await c2();
      expect(s.score).toBeGreaterThan(rawScore.score);
    } finally {
      await c();
    }
  });

  it("refuses a crossfade above D / 4", () => {
    expect(() =>
      singleLoopArgs({ input: "x", durationS: 3, crossfadeS: 1, fpsRational: "30/1", fps: 30, maxrate: "6M", out: "y" }),
    ).toThrow(/quarter/);
  });
});

describe("loop master, three clips (Step C)", () => {
  it("three 8 s clips at mixed 30/24/30 fps give 22.5 s and 675 frames", async () => {
    const clips = [
      { fps: 30 }, { fps: 24 }, { fps: 30 },
    ];
    const inputs = [];
    for (let i = 0; i < clips.length; i++) {
      const path = join(dir, `seg${i}.mp4`);
      await testClip(path, { seconds: 8, fps: clips[i].fps });
      inputs.push({ path, durationS: (await probe(path)).video!.durationS });
    }
    const first = (await probe(inputs[0].path)).video!;
    const out = join(dir, "loop3.mp4");
    const plan = joinLoopArgs({ inputs, fpsRational: first.fpsRational, fps: first.fps, maxrate: "6M", out });
    // The filter graph matches the spec's offsets: 7.5 and 15.
    const graph = plan.args[plan.args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("offset=7.5[j1]");
    expect(graph).toContain("offset=15[joined]");
    expect(graph).toContain("trim=start=22.5:end=23");
    await runOk("ffmpeg", plan.args);
    expect(plan.loopSeconds).toBeCloseTo(22.5, 6);
    expect(await countFrames(out)).toBe(675);
  });
});

describe("final render (Step 5)", () => {
  let loop: string;
  let loopSeconds: number;
  beforeAll(async () => {
    const clip = join(dir, "r_src.mp4");
    await testClip(clip, { seconds: 8, fps: 30 });
    const p = await probe(clip);
    loop = join(dir, "r_loop.mp4");
    const plan = singleLoopArgs({
      input: clip, durationS: p.video!.durationS, crossfadeS: 1.0,
      fpsRational: p.video!.fpsRational, fps: 30, maxrate: "6M", out: loop,
    });
    await runOk("ffmpeg", plan.args);
    loopSeconds = plan.loopSeconds;
  });

  it("with neither music nor ambience: exact frames and a silent AAC track", async () => {
    const out = join(dir, "r_silent.mp4");
    let last = 0;
    let ended = false;
    await runOk("ffmpeg", renderArgs({ loop, lengthS: 95, out }), {
      onStdout: progressParser(95, (f, done) => {
        last = f;
        ended ||= done;
      }),
    });
    expect(ended).toBe(true);
    expect(last).toBe(1);
    const p = await probe(out);
    expect(await countPackets(out)).toBe(95 * 30);
    expect(p.audio).toMatchObject({ codec: "aac", channels: 2, sampleRate: 48000 });
    expect(p.durationS).toBeCloseTo(95, 1);
  });

  it("with music and ambience: playlist, amix, fade out; tracklist times match", async () => {
    const tracks = [];
    for (const [i, gain] of [-30, -20, -10].entries()) {
      const raw = join(dir, `t${i}.mp3`);
      await noiseTrack(raw, { seconds: 20 + i * 5, gainDb: gain });
      const norm = join(dir, `t${i}.flac`);
      const d = (await probe(raw)).durationS;
      await normalizeTrack(raw, d, norm);
      tracks.push({ id: `t${i}`, path: norm, durationS: (await probe(norm)).durationS, title: `Track ${i}` });
    }
    const amb = join(dir, "amb.flac");
    await noiseTrack(join(dir, "amb.mp3"), { seconds: 7, gainDb: -25 });
    await normalizeTrack(join(dir, "amb.mp3"), (await probe(join(dir, "amb.mp3"))).durationS, amb);

    const T = 120;
    const order = buildPlaylist(tracks, T);
    const total = order.reduce((s, t) => s + t.durationS, 0);
    expect(total).toBeGreaterThanOrEqual(T);
    for (let i = 1; i < order.length; i++) expect(order[i].id).not.toBe(order[i - 1].id);
    const list = join(dir, "playlist.txt");
    await writeConcatList(list, order.map((t) => t.path));

    const out = join(dir, "r_full.mp4");
    await runOk("ffmpeg", renderArgs({ loop, lengthS: T, out, playlist: list, ambience: amb, musicVol: 1, ambienceVol: 0.35 }));
    const p = await probe(out);
    expect(await countPackets(out)).toBe(T * 30);
    expect(p.audio!.durationS).toBeCloseTo(T, 1);

    const txt = tracklistText(order, T);
    const starts = txt.trim().split("\n").map((l) => l.slice(0, 8));
    let t = 0;
    for (const [i, s] of starts.entries()) {
      const [h, m, sec] = s.split(":").map(Number);
      expect(h * 3600 + m * 60 + sec).toBe(Math.floor(t));
      t += order[i].durationS;
    }
  });

  it("with music only and with ambience only", async () => {
    const list = join(dir, "playlist.txt");
    for (const o of [{ playlist: list }, { ambience: join(dir, "amb.flac") }]) {
      const out = join(dir, "r_one.mp4");
      await runOk("ffmpeg", renderArgs({ loop, lengthS: 40, out, ...o }));
      expect(await countPackets(out)).toBe(1200);
      expect((await probe(out)).audio!.durationS).toBeCloseTo(40, 1);
    }
  });

  it("estimates size within 5% of the real file", async () => {
    const out = join(dir, "r_silent.mp4");
    const loopBytes = (await stat(loop)).size;
    const est = estimateRenderBytes(loopBytes, loopSeconds, 95);
    const real = (await stat(out)).size;
    expect(Math.abs(est - real) / real).toBeLessThan(0.05);
  });

  it.skipIf(!process.env.FULL)("PHASE 2 CHECK: an 8 s upload becomes a 1-hour MP4 with exactly 3600 x fps frames", async () => {
    const out = join(dir, "r_hour.mp4");
    await runOk("ffmpeg", renderArgs({ loop, lengthS: 3600, out }));
    expect(await countPackets(out)).toBe(3600 * 30);
    expect((await probe(out)).durationS).toBeCloseTo(3600, 1);
  }, 600_000);
});

describe("track ingest (Step 3)", () => {
  it("tracks at about -48, -30 and -22 LUFS all land within 0.5 LU of -16", async () => {
    for (const gain of [-44, -26, -18]) {
      const raw = join(dir, `l${gain}.mp3`);
      await noiseTrack(raw, { seconds: 30, gainDb: gain });
      const norm = join(dir, `l${gain}.flac`);
      const { inputLufs } = await normalizeTrack(raw, 30, norm);
      expect(inputLufs).toBeLessThan(-14);
      const p = await probe(norm);
      expect(p.audio).toMatchObject({ codec: "flac", channels: 2, sampleRate: 48000 });
      // Measure the body, skipping the fades.
      const body = join(dir, `l${gain}_body.flac`);
      await runOk("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", "1", "-t", "25", "-i", norm, "-y", body]);
      const m = await measureLoudness(body);
      expect(Math.abs(Number(m.input_i) - -16)).toBeLessThanOrEqual(0.5);
    }
  });
});

describe("helpers", () => {
  it("doubles bitrates", () => {
    expect(doubleRate("6M")).toBe("12M");
    expect(doubleRate("4500k")).toBe("9000k");
  });
  it("parses -progress output", () => {
    const seen: number[] = [];
    const feed = progressParser(10, (f) => seen.push(f));
    feed("frame=1\nout_time_us=5000");
    feed("000\nprogress=continue\nout_time_us=10000000\nprogress=end\n");
    expect(seen).toEqual([0.5, 1, 1]);
  });
  it("matches the spec's size table at 6 Mbps", () => {
    // 6 Mbps video: 750000 bytes per second of loop.
    const gb = (h: number) => estimateRenderBytes(750000 * 22.5, 22.5, h * 3600) / 1e9;
    expect(gb(1)).toBeCloseTo(2.8, 1);
    expect(gb(10)).toBeCloseTo(27.9, 1);
    expect(gb(12)).toBeCloseTo(33.4, 1);
  });
});
