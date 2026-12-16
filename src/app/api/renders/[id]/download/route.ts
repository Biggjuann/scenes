import { eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError } from "@/lib/http";
import { getAsset } from "@/lib/records";
import { presignGet } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Redirects to a presigned bucket URL (24 hours), so bytes never pass through the app. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const file = new URL(req.url).searchParams.get("file") === "tracklist" ? "tracklist" : "video";
  await ready();
  const render = (await db.select().from(schema.renders).where(eq(schema.renders.id, id)).limit(1))[0];
  if (!render) return jsonError(404, "render not found");
  const asset = await getAsset(file === "video" ? render.assetId : render.tracklistAssetId);
  if (!asset) return jsonError(404, file === "video" ? "this render isn't finished" : "this render has no tracklist");

  const hours = Math.round(render.lengthS / 3600);
  const base = `scene-${render.id}-${hours ? `${hours}h` : `${Math.round(render.lengthS / 60)}m`}`;
  const url = await presignGet(asset.storageKey, {
    expiresIn: 24 * 3600,
    downloadName: file === "video" ? `${base}.mp4` : `${base}-tracklist.txt`,
  });
  return Response.redirect(new URL(url, req.url), 302);
}
