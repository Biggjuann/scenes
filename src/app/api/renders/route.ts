import { z } from "zod";
import { desc, eq, inArray } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { createJob } from "@/lib/jobs";
import { wakeRunner } from "@/lib/jobs/runner";
import { checkDiskFor } from "@/lib/jobs/renderJob";
import { getAsset, getAssets, getSettings, newId, previewUrl, storageUsedBytes } from "@/lib/records";
import { estimateRenderBytes, buildPlaylist, MIN_LENGTH_S, MAX_LENGTH_S } from "@/lib/media/render";
import { listTracks } from "@/lib/tracks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  loopId: z.string(),
  lengthS: z.number().int().min(MIN_LENGTH_S).max(MAX_LENGTH_S),
  /** Only return the size estimate and the disk check; queue nothing. */
  estimateOnly: z.boolean().optional(),
  /** Shuffle every ready music track in this theme... */
  themeId: z.string().optional(),
  /** ...or only these tracks (one track plays on repeat). Takes precedence over themeId. */
  trackIds: z.array(z.string()).max(500).optional(),
  ambienceTrackId: z.string().nullable().optional(),
  musicVol: z.number().min(0).max(2).optional(),
  ambienceVol: z.number().min(0).max(2).optional(),
});

/** Returns the size estimate and queues a render job. */
export async function POST(req: Request) {
  const { data, res } = await parseBody(req, Body);
  if (res) return res;
  await ready();

  const loop = (await db.select().from(schema.loops).where(eq(schema.loops.id, data.loopId)).limit(1))[0];
  const loopAsset = await getAsset(loop?.assetId);
  if (!loop || !loopAsset || !loop.durationS) return jsonError(404, "that loop isn't built yet");

  const estimatedBytes = estimateRenderBytes(loopAsset.bytes ?? 0, loop.durationS, data.lengthS);
  const disk = await checkDiskFor(estimatedBytes, loopAsset.bytes ?? 0);
  if (data.estimateOnly) {
    return Response.json({ estimatedBytes, allowed: disk.ok, message: disk.ok ? null : disk.message });
  }
  if (!disk.ok) return jsonError(422, disk.message, { estimatedBytes });

  // Music pool, then the played order: shuffled, repeated to cover the length,
  // no back-to-back repeats. Stored in played order so a restart replays the same mix.
  let pool: Awaited<ReturnType<typeof listTracks>> = [];
  if (data.trackIds?.length) {
    pool = await listTracks({ ids: data.trackIds, kind: "music", readyOnly: true });
    if (pool.length !== new Set(data.trackIds).size) return jsonError(400, "some chosen tracks are missing or not ready");
  } else if (data.themeId) {
    pool = await listTracks({ themeId: data.themeId, kind: "music", readyOnly: true });
    if (pool.length === 0) return jsonError(400, "that theme has no ready music tracks");
  }
  const order = buildPlaylist(
    pool.map((t) => ({ id: t.id, durationS: t.durationS ?? 0 })),
    data.lengthS,
  ).map((t) => t.id);
  if (data.ambienceTrackId) {
    const [amb] = await listTracks({ ids: [data.ambienceTrackId], kind: "ambience", readyOnly: true });
    if (!amb) return jsonError(400, "that ambience track is missing or not ready");
  }

  const settings = await getSettings();
  const renderId = newId();
  await db.insert(schema.renders).values({
    id: renderId,
    loopId: loop.id,
    lengthS: data.lengthS,
    trackIds: order,
    ambienceTrackId: data.ambienceTrackId ?? null,
    musicVol: data.musicVol ?? settings.musicVol,
    ambienceVol: data.ambienceVol ?? settings.ambienceVol,
    status: "queued",
    estimatedBytes,
  });
  const jobId = await createJob("render", { renderId });
  await db.update(schema.renders).set({ jobId }).where(eq(schema.renders.id, renderId));
  wakeRunner();
  return Response.json({ renderId, jobId, estimatedBytes });
}

/** Render library with live job progress and total storage used. `?active=1` returns only unfinished renders. */
export async function GET(req: Request) {
  await ready();
  const activeOnly = new URL(req.url).searchParams.get("active") === "1";
  const renders = await db
    .select()
    .from(schema.renders)
    .where(activeOnly ? inArray(schema.renders.status, ["queued", "rendering"]) : undefined)
    .orderBy(desc(schema.renders.createdAt))
    .limit(200);

  const jobIds = renders.map((r) => r.jobId).filter((x): x is string => !!x);
  const jobs = jobIds.length ? await db.select().from(schema.jobs).where(inArray(schema.jobs.id, jobIds)) : [];
  const loopIds = [...new Set(renders.map((r) => r.loopId))];
  const loops = loopIds.length ? await db.select().from(schema.loops).where(inArray(schema.loops.id, loopIds)) : [];
  const loopAssets = await getAssets(loops.map((l) => l.assetId).filter((x): x is string => !!x));

  const out = renders.map((r) => {
    const job = jobs.find((j) => j.id === r.jobId);
    const loop = loops.find((l) => l.id === r.loopId);
    const la = loopAssets.find((a) => a.id === loop?.assetId);
    return {
      ...r,
      job: job ? { status: job.status, progress: job.progress, step: job.step, error: job.error, attempts: job.attempts } : null,
      loopUrl: previewUrl(la?.storageKey),
      seamScore: loop?.seamScore ?? null,
    };
  });
  if (activeOnly) return Response.json({ renders: out });
  return Response.json({ renders: out, storageBytes: await storageUsedBytes() });
}
