import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { probe } from "@/lib/media/probe";
import { workDir } from "@/lib/scratch";
import { newKey, putFile } from "@/lib/storage";
import { createAsset, newId, previewUrl } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const MIN_SECONDS = 4; // a 1.0 s crossfade must stay under D / 4

class TooLarge extends Error {}

/**
 * Upload an MP4 as a loop source. The body is the raw file (not a form), so
 * it streams to scratch disk without buffering, is probed, then streams to
 * the bucket. This route is outside middleware; see src/lib/auth.ts.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireSession(req);
  if (denied) return denied;
  const { id: sceneId } = await params;

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD_BYTES) return jsonError(413, "uploads are capped at 500 MB");
  if (!req.body) return jsonError(400, "send the MP4 file as the request body");

  await ready();
  const scene = (await db.select().from(schema.scenes).where(eq(schema.scenes.id, sceneId)).limit(1))[0];
  if (!scene) return jsonError(404, "scene not found");

  const { dir, cleanup } = await workDir("upload");
  try {
    const path = join(dir, "upload.mp4");
    let seen = 0;
    const cap = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        seen += chunk.length;
        if (seen > MAX_UPLOAD_BYTES) cb(new TooLarge());
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(req.body as import("node:stream/web").ReadableStream),
        cap,
        createWriteStream(path),
      );
    } catch (e) {
      if (e instanceof TooLarge) return jsonError(413, "uploads are capped at 500 MB");
      throw e;
    }

    let p;
    try {
      p = await probe(path);
    } catch {
      return jsonError(422, "that file isn't a video ffmpeg can read");
    }
    if (!p.video) return jsonError(422, "that file has no video stream");
    if (p.video.durationS < MIN_SECONDS) {
      return jsonError(422, `the video must be at least ${MIN_SECONDS} seconds long`);
    }

    const key = newKey("clip", "mp4");
    await putFile(path, key);
    const assetId = await createAsset({
      kind: "clip",
      storageKey: key,
      bytes: seen,
      width: p.video.width,
      height: p.video.height,
      fps: p.video.fps,
      durationS: p.video.durationS,
      meta: { codec: p.video.codec, fpsRational: p.video.fpsRational, hasAudio: !!p.audio, originalName: req.headers.get("x-filename") },
    });
    const pos = await db
      .select({ n: sql<number>`coalesce(max(${schema.clips.position}), -1) + 1` })
      .from(schema.clips)
      .where(eq(schema.clips.sceneId, sceneId));
    const clipId = newId();
    await db.insert(schema.clips).values({
      id: clipId,
      sceneId,
      assetId,
      position: Number(pos[0]?.n ?? 0),
      source: "upload",
    });
    await db.update(schema.scenes).set({ status: "clips" }).where(eq(schema.scenes.id, sceneId));

    return Response.json({
      clipId,
      assetId,
      url: previewUrl(key),
      width: p.video.width,
      height: p.video.height,
      fps: p.video.fps,
      durationS: p.video.durationS,
    });
  } catch (e) {
    console.error("upload failed:", e);
    return jsonError(500, `upload failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await cleanup();
  }
}
