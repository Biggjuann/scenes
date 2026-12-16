import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { createJob } from "@/lib/jobs";
import { wakeRunner } from "@/lib/jobs/runner";
import { newId } from "@/lib/records";
import { validateRights } from "@/lib/rights";
import { TrackFields, emptyToNull } from "@/lib/trackInput";
import { listTracks, setTrackThemes } from "@/lib/tracks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const tracks = await listTracks({
    kind: q.get("kind") ?? undefined,
    themeId: q.get("themeId") ?? undefined,
    readyOnly: q.get("ready") === "1",
  });
  return Response.json({ tracks });
}

const Body = TrackFields.extend({
  /** Seeding only: the server downloads the file from here and ingests it. */
  downloadUrl: z.string().url().max(2000).optional(),
});

/**
 * Adds a track to the bank. Rights are validated first and a track that fits
 * no rights basis is rejected. With downloadUrl, an ingest job is queued now;
 * otherwise upload the file to /api/upload/tracks/[id], which queues it.
 */
export async function POST(req: Request) {
  const { data: raw, res } = await parseBody(req, Body);
  if (res) return res;
  const data = emptyToNull(raw);
  const issues = validateRights(data);
  if (issues.length) return jsonError(422, "rights check failed", { issues });

  await ready();
  const id = newId();
  const { themeIds, downloadUrl, ...fields } = data;
  await db.insert(schema.tracks).values({
    id,
    ...fields,
    compositionCc0: fields.compositionCc0 ?? false,
    hasVocals: fields.hasVocals ?? false,
    status: downloadUrl ? "ingesting" : "awaiting_file",
  });
  await setTrackThemes(id, themeIds ?? []);
  let jobId: string | null = null;
  if (downloadUrl) {
    jobId = await createJob("ingest", { trackId: id, downloadUrl });
    await db.update(schema.tracks).set({ jobId }).where(eq(schema.tracks.id, id));
    wakeRunner();
  }
  return Response.json({ id, jobId });
}
