import "server-only";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { runOk } from "@/lib/ffmpeg";
import { probe, countPackets } from "@/lib/media/probe";
import { renderArgs, estimateRenderBytes, writeConcatList, tracklistText } from "@/lib/media/render";
import { progressParser } from "@/lib/media/progress";
import { workDir, scratchSpace } from "@/lib/scratch";
import { deleteObject, downloadToFile, newKey, putBuffer, putFile } from "@/lib/storage";
import { createAsset, deleteAssets, getAsset, getAssets, getSettings } from "@/lib/records";
import { inArray } from "drizzle-orm";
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

    // An earlier attempt may have finished uploading before being interrupted.
    if (render.assetId || render.tracklistAssetId) {
      await deleteAssets([render.assetId, render.tracklistAssetId]);
      await db.update(schema.renders).set({ assetId: null, tracklistAssetId: null }).where(eq(schema.renders.id, renderId));
    }

    // Music (in played order) and ambience, all already normalized FLAC.
    const wanted = [...new Set([...render.trackIds, ...(render.ambienceTrackId ? [render.ambienceTrackId] : [])])];
    const tracks = wanted.length ? await db.select().from(schema.tracks).where(inArray(schema.tracks.id, wanted)) : [];
    for (const id of wanted) {
      const t = tracks.find((x) => x.id === id);
      if (!t || t.status !== "ready" || !t.normalizedAssetId) throw new Error(`a track in this render is missing or not ready (${id})`);
    }
    const trackAssets = await getAssets(tracks.map((t) => t.normalizedAssetId!));

    const estimate = estimateRenderBytes(loopAsset.bytes ?? 0, loop.durationS, render.lengthS);
    const disk = await checkDiskFor(estimate, loopAsset.bytes ?? 0);
    if (!disk.ok) throw new Error(disk.message);

    await setStatus("rendering");
    const { dir, cleanup } = await workDir(`render-${renderId}`);
    try {
      update(1, "downloading loop");
      const loopPath = join(dir, "loop.mp4");
      await downloadToFile(loopAsset.storageKey, loopPath);

      const local = new Map<string, string>();
      for (const t of tracks) {
        const path = join(dir, `track-${t.id}.flac`);
        await downloadToFile(trackAssets.find((a) => a.id === t.normalizedAssetId)!.storageKey, path);
        local.set(t.id, path);
      }
      let playlist: string | undefined;
      if (render.trackIds.length) {
        playlist = join(dir, "playlist.txt");
        await writeConcatList(playlist, render.trackIds.map((id) => local.get(id)!));
      }
      const ambience = render.ambienceTrackId ? local.get(render.ambienceTrackId) : undefined;

      const out = join(dir, "render.mp4");
      update(2, "rendering");
      const args = renderArgs({
        loop: loopPath,
        lengthS: render.lengthS,
        out,
        playlist,
        ambience,
        musicVol: render.musicVol,
        ambienceVol: render.ambienceVol,
      });
      await runOk("ffmpeg", args, {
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
      let tracklistAssetId: string | null = null;
      if (playlist || ambience) {
        const byId = new Map(tracks.map((t) => [t.id, t]));
        const txt = tracklistText(
          render.trackIds.map((id) => ({ ...byId.get(id)!, durationS: byId.get(id)!.durationS ?? 0 })),
          render.lengthS,
          render.ambienceTrackId ? byId.get(render.ambienceTrackId) : null,
        );
        const tkey = newKey("tracklist", "txt");
        const { bytes: tbytes } = await putBuffer(Buffer.from(txt, "utf8"), tkey);
        tracklistAssetId = await createAsset({ kind: "tracklist", storageKey: tkey, bytes: tbytes });
      }

      const settings = await getSettings();
      const now = Math.floor(Date.now() / 1000);
      await db
        .update(schema.renders)
        .set({ status: "done", assetId, tracklistAssetId, bytes, expiresAt: now + settings.retentionDays * 86400 })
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
