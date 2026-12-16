import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { getAssets, previewUrl } from "@/lib/records";

/** Tracks with their theme ids and an audition URL for the normalized file. */
export async function listTracks(filter: { kind?: string; themeId?: string; ids?: string[]; readyOnly?: boolean } = {}) {
  await ready();
  let ids: string[] | undefined = filter.ids;
  if (filter.themeId) {
    const inTheme = await db.select().from(schema.trackThemes).where(eq(schema.trackThemes.themeId, filter.themeId));
    const themed = inTheme.map((r) => r.trackId);
    ids = ids ? ids.filter((i) => themed.includes(i)) : themed;
  }
  if (ids && ids.length === 0) return [];
  const conds = [];
  if (ids) conds.push(inArray(schema.tracks.id, ids));
  if (filter.kind) conds.push(eq(schema.tracks.kind, filter.kind as "music" | "ambience"));
  if (filter.readyOnly) conds.push(eq(schema.tracks.status, "ready"));
  const { and } = await import("drizzle-orm");
  const rows = await db
    .select()
    .from(schema.tracks)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(schema.tracks.title));
  if (rows.length === 0) return [];
  const links = await db.select().from(schema.trackThemes).where(inArray(schema.trackThemes.trackId, rows.map((r) => r.id)));
  const assets = await getAssets(rows.map((r) => r.normalizedAssetId).filter((x): x is string => !!x));
  return rows.map((t) => ({
    ...t,
    themeIds: links.filter((l) => l.trackId === t.id).map((l) => l.themeId),
    auditionUrl: previewUrl(assets.find((a) => a.id === t.normalizedAssetId)?.storageKey),
  }));
}

export async function setTrackThemes(trackId: string, themeIds: string[]) {
  await db.delete(schema.trackThemes).where(eq(schema.trackThemes.trackId, trackId));
  const valid = themeIds.length
    ? (await db.select({ id: schema.themes.id }).from(schema.themes).where(inArray(schema.themes.id, themeIds))).map((t) => t.id)
    : [];
  if (valid.length) await db.insert(schema.trackThemes).values(valid.map((themeId) => ({ trackId, themeId })));
}
