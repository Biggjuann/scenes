import "server-only";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { runOk } from "@/lib/ffmpeg";
import { probe, countFrames } from "@/lib/media/probe";
import { singleLoopArgs, joinLoopArgs, seamPreviewArgs } from "@/lib/media/loop";
import { seamScore } from "@/lib/media/seam";
import { progressParser } from "@/lib/media/progress";
import { workDir } from "@/lib/scratch";
import { downloadToFile, newKey, putFile } from "@/lib/storage";
import { createAsset, getAssets, getSettings } from "@/lib/records";
import type { JobHandler } from "./handlers";

/** Builds the loop master, the seam preview and the seam score for one `loops` row. */
export const loopJob: JobHandler = async ({ job, update, signal }) => {
  const loopId = String(job.input?.loopId ?? "");
  const loop = (await db.select().from(schema.loops).where(eq(schema.loops.id, loopId)).limit(1))[0];
  if (!loop) throw new Error(`loop ${loopId} not found`);

  const clipRows = await db.select().from(schema.clips).where(inArray(schema.clips.id, loop.clipIds));
  const clips = loop.clipIds.map((id) => clipRows.find((c) => c.id === id));
  if (clips.some((c) => !c?.assetId)) throw new Error("a clip in this loop has no video yet");
  const assets = await getAssets(clips.map((c) => c!.assetId!));
  const settings = await getSettings();

  const { dir, cleanup } = await workDir(`loop-${loopId}`);
  try {
    update(2, "downloading clips");
    const inputs: { path: string; durationS: number }[] = [];
    let first: Awaited<ReturnType<typeof probe>>["video"];
    for (const [i, c] of clips.entries()) {
      const asset = assets.find((a) => a.id === c!.assetId)!;
      const path = join(dir, `clip${i}.mp4`);
      await downloadToFile(asset.storageKey, path);
      const p = await probe(path);
      if (!p.video) throw new Error(`clip ${i + 1} has no video stream`);
      first ??= p.video;
      // Probed durations, never requested ones.
      inputs.push({ path, durationS: p.video.durationS });
    }

    const out = join(dir, "loop.mp4");
    const common = { fpsRational: first!.fpsRational, fps: first!.fps, maxrate: settings.loopMaxrate, out };
    const plan =
      inputs.length === 1
        ? singleLoopArgs({ input: inputs[0].path, durationS: inputs[0].durationS, crossfadeS: loop.crossfadeS, ...common })
        : joinLoopArgs({ inputs, crossfadeS: loop.crossfadeS, ...common });

    update(5, "encoding loop master");
    await runOk("ffmpeg", plan.args, {
      signal,
      onStdout: progressParser(plan.loopSeconds, (f) => update(5 + f * 60, "encoding loop master")),
    });

    update(66, "checking frames");
    const frames = await countFrames(out);
    if (frames !== plan.expectedFrames) {
      console.warn(`loop ${loopId}: ${frames} frames, expected ${plan.expectedFrames}`);
    }

    update(70, "making seam preview");
    const seam = join(dir, "seam.mp4");
    await runOk("ffmpeg", seamPreviewArgs(out, seam), { signal });

    update(75, "scoring seam");
    const seamDir = join(dir, "seamframes");
    await (await import("node:fs/promises")).mkdir(seamDir);
    const score = await seamScore(out, frames, seamDir);

    update(85, "uploading");
    const loopProbe = await probe(out);
    const loopBytes = (await stat(out)).size;
    const loopKey = newKey("loop", "mp4");
    await putFile(out, loopKey, { signal, onProgress: (f) => update(85 + f * 10, "uploading") });
    const seamKey = newKey("seam", "mp4");
    await putFile(seam, seamKey, { signal });

    const durationS = frames / first!.fps;
    const loopAssetId = await createAsset({
      kind: "loop",
      storageKey: loopKey,
      bytes: loopBytes,
      width: loopProbe.video!.width,
      height: loopProbe.video!.height,
      fps: first!.fps,
      durationS,
      meta: { frames, expectedFrames: plan.expectedFrames, fpsRational: first!.fpsRational },
    });
    const seamAssetId = await createAsset({
      kind: "seam",
      storageKey: seamKey,
      bytes: (await stat(seam)).size,
      width: loopProbe.video!.width,
      height: loopProbe.video!.height,
      fps: first!.fps,
      durationS: durationS * 2,
    });
    await db
      .update(schema.loops)
      .set({
        assetId: loopAssetId,
        seamAssetId,
        durationS,
        bitrate: Math.round((loopBytes * 8) / durationS),
        seamScore: Number(score.score.toFixed(3)),
      })
      .where(eq(schema.loops.id, loopId));
    await db.update(schema.scenes).set({ status: "looped" }).where(eq(schema.scenes.id, loop.sceneId));

    return { loopId, frames, durationS, seam: score };
  } finally {
    await cleanup();
  }
};
