import { asc, desc, eq, inArray } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError } from "@/lib/http";
import { getAssets, previewUrl } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Everything the New video screen needs to resume a scene. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await ready();
  const scene = (await db.select().from(schema.scenes).where(eq(schema.scenes.id, id)).limit(1))[0];
  if (!scene) return jsonError(404, "scene not found");

  const clips = await db.select().from(schema.clips).where(eq(schema.clips.sceneId, id)).orderBy(asc(schema.clips.position));
  const loops = await db.select().from(schema.loops).where(eq(schema.loops.sceneId, id)).orderBy(desc(schema.loops.createdAt));
  const assets = await getAssets(
    [...clips.map((c) => c.assetId), ...loops.flatMap((l) => [l.assetId, l.seamAssetId])].filter(
      (x): x is string => !!x,
    ),
  );
  const byId = new Map(assets.map((a) => [a.id, a]));
  const jobIds = loops.map((l) => l.jobId).filter((x): x is string => !!x);
  const loopJobs = await db
    .select()
    .from(schema.jobs)
    .where(inArray(schema.jobs.id, jobIds.length ? jobIds : ["-"]));

  return Response.json({
    scene,
    clips: clips.map((c) => {
      const a = c.assetId ? byId.get(c.assetId) : undefined;
      return { ...c, asset: a ? { ...a, url: previewUrl(a.storageKey) } : null };
    }),
    loops: loops.map((l) => {
      const a = l.assetId ? byId.get(l.assetId) : undefined;
      const s = l.seamAssetId ? byId.get(l.seamAssetId) : undefined;
      return {
        ...l,
        url: previewUrl(a?.storageKey),
        seamUrl: previewUrl(s?.storageKey),
        bytes: a?.bytes ?? null,
        job: loopJobs.find((j) => j.id === l.jobId) ?? null,
      };
    }),
  });
}
