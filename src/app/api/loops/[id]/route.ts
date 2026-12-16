import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { getAssets, previewUrl } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function load(id: string) {
  await ready();
  return (await db.select().from(schema.loops).where(eq(schema.loops.id, id)).limit(1))[0];
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const loop = await load((await params).id);
  if (!loop) return jsonError(404, "loop not found");
  const assets = await getAssets([loop.assetId, loop.seamAssetId].filter((x): x is string => !!x));
  const key = (id: string | null) => assets.find((a) => a.id === id)?.storageKey;
  const job = loop.jobId
    ? (await db.select().from(schema.jobs).where(eq(schema.jobs.id, loop.jobId)).limit(1))[0]
    : null;
  return Response.json({
    loop: {
      ...loop,
      url: previewUrl(key(loop.assetId)),
      seamUrl: previewUrl(key(loop.seamAssetId)),
      bytes: assets.find((a) => a.id === loop.assetId)?.bytes ?? null,
      job,
    },
  });
}

const Patch = z.object({ accepted: z.boolean() });

/** Accept (or un-accept) a loop after reviewing the previews and seam score. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { data, res } = await parseBody(req, Patch);
  if (res) return res;
  const loop = await load((await params).id);
  if (!loop) return jsonError(404, "loop not found");
  if (data.accepted && !loop.assetId) return jsonError(409, "the loop hasn't finished building");
  await db.update(schema.loops).set({ accepted: data.accepted }).where(eq(schema.loops.id, loop.id));
  if (data.accepted) await db.update(schema.scenes).set({ status: "accepted" }).where(eq(schema.scenes.id, loop.sceneId));
  return Response.json({ ok: true });
}
