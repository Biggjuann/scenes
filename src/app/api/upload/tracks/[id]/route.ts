import { Readable, Transform } from "node:stream";
import { eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { createJob } from "@/lib/jobs";
import { wakeRunner } from "@/lib/jobs/runner";
import { createAsset, deleteAssets } from "@/lib/records";
import { newKey, putStream } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const EXT: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
};

class TooLarge extends Error {}

/**
 * The audio file for a track created with POST /api/tracks. The raw body
 * streams to the bucket as the original, then an ingest job is queued.
 * Outside middleware so the body is never buffered; see src/lib/auth.ts.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireSession(req);
  if (denied) return denied;
  const { id } = await params;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return jsonError(413, "uploads are capped at 500 MB");
  if (!req.body) return jsonError(400, "send the audio file as the request body");

  await ready();
  const track = (await db.select().from(schema.tracks).where(eq(schema.tracks.id, id)).limit(1))[0];
  if (!track) return jsonError(404, "track not found");

  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const nameExt = decodeURIComponent(req.headers.get("x-filename") ?? "").split(".").pop()?.toLowerCase();
  const ext = EXT[type] ?? (nameExt && /^(mp3|flac|wav|ogg|m4a|aac|opus)$/.test(nameExt) ? nameExt : "mp3");

  let seen = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _e, cb) {
      seen += chunk.length;
      cb(seen > MAX_UPLOAD_BYTES ? new TooLarge() : null, chunk);
    },
  });
  const key = newKey("track-original", ext);
  try {
    const src = Readable.fromWeb(req.body as import("node:stream/web").ReadableStream);
    src.on("error", (e) => cap.destroy(e)); // client went away
    src.pipe(cap);
    await putStream(cap, key);
  } catch (e) {
    if (e instanceof TooLarge || cap.errored instanceof TooLarge) return jsonError(413, "uploads are capped at 500 MB");
    return jsonError(500, `upload failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const previous = [track.originalAssetId, track.normalizedAssetId];
  const originalAssetId = await createAsset({
    kind: "track_original",
    storageKey: key,
    bytes: seen,
    meta: { originalName: req.headers.get("x-filename"), contentType: type },
  });
  const jobId = await createJob("ingest", { trackId: id });
  await db
    .update(schema.tracks)
    .set({ originalAssetId, normalizedAssetId: null, jobId, status: "ingesting", error: null })
    .where(eq(schema.tracks.id, id));
  await deleteAssets(previous);
  wakeRunner();
  return Response.json({ jobId, bytes: seen });
}
