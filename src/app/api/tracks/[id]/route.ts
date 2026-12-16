import { eq, inArray, sql } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { createJob } from "@/lib/jobs";
import { wakeRunner } from "@/lib/jobs/runner";
import { deleteAssets } from "@/lib/records";
import { validateRights } from "@/lib/rights";
import { TrackFields, emptyToNull } from "@/lib/trackInput";
import { listTracks, setTrackThemes } from "@/lib/tracks";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function load(id: string) {
  await ready();
  return (await db.select().from(schema.tracks).where(eq(schema.tracks.id, id)).limit(1))[0];
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [track] = await listTracks({ ids: [id] });
  if (!track) return jsonError(404, "track not found");
  const job = track.jobId ? (await db.select().from(schema.jobs).where(eq(schema.jobs.id, track.jobId)).limit(1))[0] : null;
  return Response.json({ track, job });
}

const Patch = TrackFields.partial().extend({ reingest: z.boolean().optional() });

/** Edits a track. Rights are re-checked against the merged record. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data: raw, res } = await parseBody(req, Patch);
  if (res) return res;
  const track = await load(id);
  if (!track) return jsonError(404, "track not found");
  const { themeIds, reingest, ...patch } = emptyToNull(raw);
  const merged = { ...track, ...patch, kind: (patch.kind ?? track.kind) as "music" | "ambience" };
  const issues = validateRights(merged);
  if (issues.length) return jsonError(422, "rights check failed", { issues });

  if (Object.keys(patch).length) await db.update(schema.tracks).set(patch).where(eq(schema.tracks.id, id));
  if (themeIds) await setTrackThemes(id, themeIds);
  if (reingest) {
    if (!track.originalAssetId) return jsonError(409, "upload a file first");
    const jobId = await createJob("ingest", { trackId: id });
    await db.update(schema.tracks).set({ jobId, status: "ingesting", error: null }).where(eq(schema.tracks.id, id));
    wakeRunner();
  }
  return Response.json({ ok: true });
}

/** Deletes the track and its bucket objects. Refused while an unfinished render uses it. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const track = await load(id);
  if (!track) return jsonError(404, "track not found");
  const busy = await db
    .select({ id: schema.renders.id })
    .from(schema.renders)
    .where(
      sql`${schema.renders.status} IN ('queued','rendering') AND (${schema.renders.trackIds} ? ${id} OR ${schema.renders.ambienceTrackId} = ${id})`,
    );
  if (busy.length) return jsonError(409, "a render that is still running uses this track");
  await deleteAssets([track.originalAssetId, track.normalizedAssetId]);
  await db.delete(schema.trackThemes).where(eq(schema.trackThemes.trackId, id));
  await db.delete(schema.tracks).where(inArray(schema.tracks.id, [id]));
  return Response.json({ ok: true });
}
