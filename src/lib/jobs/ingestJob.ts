import "server-only";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ingestAudioFile } from "@/lib/media/ingest";
import { validateRights } from "@/lib/rights";
import { workDir } from "@/lib/scratch";
import { downloadToFile, fetchUrlToFile, newKey, putFile } from "@/lib/storage";
import { createAsset, deleteAssets, getAsset } from "@/lib/records";
import type { JobHandler } from "./handlers";

const AUDIO_EXT = /\.(mp3|flac|wav|ogg|oga|m4a|aac|opus)$/i;

/**
 * The five ingest steps, in order: validate rights, probe, loudnorm to
 * -16 LUFS, fades, then store the original and a 48 kHz stereo FLAC.
 * The original is either already in the bucket (browser upload) or fetched
 * from input.downloadUrl (seeding from music/manifest.json).
 */
export const ingestJob: JobHandler = async ({ job, update }) => {
  const trackId = String(job.input?.trackId ?? "");
  const downloadUrl = job.input?.downloadUrl ? String(job.input.downloadUrl) : null;
  const track = (await db.select().from(schema.tracks).where(eq(schema.tracks.id, trackId)).limit(1))[0];
  if (!track) throw new Error(`track ${trackId} not found`);
  const fail = async (msg: string) => {
    await db.update(schema.tracks).set({ status: "error", error: msg }).where(eq(schema.tracks.id, trackId));
    return new Error(msg);
  };

  try {
    update(2, "checking rights");
    const issues = validateRights({ ...track, kind: track.kind as "music" | "ambience" });
    if (issues.length) throw await fail(`rights check failed: ${issues.map((i) => i.message).join("; ")}`);
    await db.update(schema.tracks).set({ status: "ingesting", error: null }).where(eq(schema.tracks.id, trackId));

    const { dir, cleanup } = await workDir(`ingest-${trackId}`);
    try {
      let originalAssetId = track.originalAssetId;
      let ext = "mp3";
      const src = join(dir, "original");

      update(5, "fetching the file");
      if (downloadUrl) {
        const u = new URL(downloadUrl);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw await fail("download URL must be http or https");
        ext = AUDIO_EXT.exec(u.pathname)?.[1]?.toLowerCase() ?? "mp3";
        await fetchUrlToFile(downloadUrl, src);
      } else {
        const orig = await getAsset(originalAssetId);
        if (!orig) throw await fail("no file was uploaded for this track");
        ext = orig.storageKey.split(".").pop() ?? "mp3";
        await downloadToFile(orig.storageKey, src);
      }

      update(15, "probing and normalizing");
      const out = join(dir, "track.flac");
      let r;
      try {
        r = await ingestAudioFile(src, out);
      } catch (e) {
        throw await fail(e instanceof Error ? e.message : String(e));
      }

      update(80, "storing");
      if (downloadUrl) {
        const key = newKey("track-original", ext);
        const { bytes } = await putFile(src, key);
        originalAssetId = await createAsset({
          kind: "track_original",
          storageKey: key,
          bytes,
          durationS: r.original.durationS,
          meta: { ...r.original, downloadUrl },
        });
      }
      const normKey = newKey("track", "flac");
      await putFile(out, normKey);
      // A re-ingest replaces the previous normalized file.
      if (track.normalizedAssetId) await deleteAssets([track.normalizedAssetId]);
      const normalizedAssetId = await createAsset({
        kind: "track_normalized",
        storageKey: normKey,
        bytes: (await stat(out)).size,
        durationS: r.durationS,
        meta: { inputLufs: r.inputLufs, outputLufs: r.outputLufs, sampleRate: 48000, channels: 2 },
      });

      await db
        .update(schema.tracks)
        .set({
          status: "ready",
          error: null,
          originalAssetId,
          normalizedAssetId,
          durationS: r.durationS,
          loudnessLufs: Number(r.outputLufs.toFixed(2)),
        })
        .where(eq(schema.tracks.id, trackId));
      return { trackId, ...r };
    } finally {
      await cleanup();
    }
  } catch (e) {
    const t = (await db.select({ status: schema.tracks.status }).from(schema.tracks).where(eq(schema.tracks.id, trackId)))[0];
    if (t && t.status !== "error") await fail(e instanceof Error ? e.message : String(e));
    throw e;
  }
};
