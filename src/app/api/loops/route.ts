import { desc, isNotNull } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { getAssets, previewUrl } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Loop library: finished loop masters, newest first. */
export async function GET() {
  await ready();
  const loops = await db
    .select()
    .from(schema.loops)
    .where(isNotNull(schema.loops.assetId))
    .orderBy(desc(schema.loops.createdAt))
    .limit(200);
  const assets = await getAssets(loops.flatMap((l) => [l.assetId!, ...(l.seamAssetId ? [l.seamAssetId] : [])]));
  const key = (id: string | null) => assets.find((a) => a.id === id)?.storageKey;
  return Response.json({
    loops: loops.map((l) => ({
      ...l,
      url: previewUrl(key(l.assetId)),
      seamUrl: previewUrl(key(l.seamAssetId)),
      bytes: assets.find((a) => a.id === l.assetId)?.bytes ?? null,
    })),
  });
}
