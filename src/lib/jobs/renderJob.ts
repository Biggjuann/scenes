import "server-only";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { runOk } from "@/lib/ffmpeg";
import { probe, countPackets } from "@/lib/media/probe";
import { renderArgs, estimateRenderBytes } from "@/lib/media/render";
import { progressParser } from "@/lib/media/progress";
import { workDir, scratchSpace } from "@/lib/scratch";
import { deleteObject, downloadToFile, newKey, putFile } from "@/lib/storage";
import { createAsset, getAsset, getSettings } from "@/lib/records";
import type { JobHandler } from "./handlers";

/** Refuse a render whose estimate (plus the loop master) exceeds 80% of free scratch space. */
export async function checkDiskFor(estimatedBytes: number, loopBytes: number) {
  const { freeBytes } = await scratchSpace();
  const need = estimatedBytes + loopBytes;
  const allowed = Math.floor(freeBytes * 0.8);
  if (need > allowed) {
    const gb = (n: number) => (n / 1e9).toFixed(1);
    return {
      ok: false as const,
      message: `This render needs about ${gb(need)} GB of working space, but only ${gb(allowed)} GB is allowed (80% of ${gb(freeBytes)} GB free). Choose a shorter length.`,
    };
  }
  return { ok: true as const };
}

export const renderJob: JobHandler = async ({ job, update, signal }) => {
  const renderId = String(job.input?.renderId ?? "");
  const render = (await db.select().from(schema.renders).where(eq(schema.renders.id, renderId)).limit(1))[0];
  if (!render) throw new Error(`render ${renderId} not found`);
  const setStatus = (status: string) => db.update(schema.renders).set({ status }).where(eq(schema.renders.id, renderId));

  try {
    const loop = (await db.select().from(schema.loops).where(eq(schema.loops.id, render.loopId)).limit(1))[0];
    const loopAsset = await getAsset(loop?.assetId);
    if (!loop || !loopAsset || !loop.durationS) throw new Error("the loop master for this render is missing");

    // An earlier attempt may have uploaded before being interrupted.
    if (render.assetId) {
      await deleteObject((await getAsset(render.assetId))?.storageKey);
    }

    const estimate = estimateRenderBytes(loopAsset.bytes ?? 0, loop.durationS, render.lengthS);
    const disk = await checkDiskFor(estimate, loopAsset.bytes ?? 0);
    if (!disk.ok) throw new Error(disk.message);

    await setStatus("rendering");
    const { dir, cleanup } = await workDir(`render-${renderId}`);
    try {
      update(1, "downloading loop");
      const loopPath = join(dir, "loop.mp4");
      await downloadToFile(loopAsset.storageKey, loopPath);

      // Phase 3 adds the playlist and ambience. Until then renders are silent.
      const out = join(dir, "render.mp4");
      update(2, "rendering");
      await runOk("ffmpeg", renderArgs({ loop: loopPath, lengthS: render.lengthS, out }), {
        signal,
        onStdout: progressParser(render.lengthS, (f) => update(2 + f * 78, "rendering")),
      });

      update(80, "checking output");
      const p = await probe(out);
      const fps = loopAsset.fps ?? p.video?.fps ?? 0;
      const packets = await countPackets(out);
      const expected = Math.round(render.lengthS * fps);
      if (Math.abs(p.durationS - render.lengthS) > 1) {
        throw new Error(`render came out ${p.durationS.toFixed(2)}s long, expected ${render.lengthS}s`);
      }

      const bytes = (await stat(out)).size;
      const key = newKey("render", "mp4");
      update(82, "uploading");
      await putFile(out, key, { signal, onProgress: (f) => update(82 + f * 17, "uploading") });
      const still = (await db.select({ id: schema.renders.id }).from(schema.renders).where(eq(schema.renders.id, renderId)))[0];
      if (signal.aborted || !still) {
        await deleteObject(key); // deleted while uploading
        throw new Error("render was deleted");
      }

      const assetId = await createAsset({
        kind: "render",
        storageKey: key,
        bytes,
        width: p.video?.width,
        height: p.video?.height,
        fps,
        durationS: p.durationS,
        meta: { frames: packets, expectedFrames: expected },
      });
      const settings = await getSettings();
      const now = Math.floor(Date.now() / 1000);
      await db
        .update(schema.renders)
        .set({ status: "done", assetId, bytes, expiresAt: now + settings.retentionDays * 86400 })
        .where(eq(schema.renders.id, renderId));
      return { renderId, bytes, frames: packets, expectedFrames: expected };
    } finally {
      await cleanup();
    }
  } catch (e) {
    // An abort means the render was deleted or the server is going down; leave
    // the row to whoever aborted it (or to the re-queue on boot).
    if (!signal.aborted) await setStatus("error");
    throw e;
  }
};
