import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema, ready } from "@/lib/db";
import type { AssetKind } from "@/lib/db/schema";
import { deleteObject } from "@/lib/storage";

export const newId = () => nanoid(12);

export async function createAsset(a: {
  kind: AssetKind;
  storageKey: string;
  bytes?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  durationS?: number | null;
  meta?: Record<string, unknown>;
}) {
  await ready();
  const id = newId();
  await db.insert(schema.assets).values({ id, ...a });
  return id;
}

export async function getAsset(id: string | null | undefined) {
  if (!id) return undefined;
  await ready();
  return (await db.select().from(schema.assets).where(eq(schema.assets.id, id)).limit(1))[0];
}

export async function getAssets(ids: string[]) {
  if (ids.length === 0) return [];
  await ready();
  return db.select().from(schema.assets).where(inArray(schema.assets.id, ids));
}

/** Deletes asset rows and their bucket objects together. */
export async function deleteAssets(ids: (string | null | undefined)[]) {
  const real = ids.filter((x): x is string => !!x);
  for (const a of await getAssets(real)) {
    await deleteObject(a.storageKey);
  }
  if (real.length) await db.delete(schema.assets).where(inArray(schema.assets.id, real));
}

export async function getSettings() {
  await ready();
  return (await db.select().from(schema.settings).limit(1))[0];
}

export async function storageUsedBytes() {
  await ready();
  const r = await db.select({ total: sql<string>`coalesce(sum(${schema.assets.bytes}), 0)` }).from(schema.assets);
  return Number(r[0]?.total ?? 0);
}

/** Preview URL through the app's small-file proxy. */
export function previewUrl(storageKey: string | null | undefined) {
  return storageKey ? `/api/assets/${storageKey}` : null;
}
