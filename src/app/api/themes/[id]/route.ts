import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ name: z.string().trim().min(1).max(80) });

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data, res } = await parseBody(req, Body);
  if (res) return res;
  await ready();
  try {
    const r = await db.update(schema.themes).set({ name: data.name }).where(eq(schema.themes.id, id)).returning();
    if (r.length === 0) return jsonError(404, "theme not found");
  } catch {
    return jsonError(409, "a theme with that name already exists");
  }
  return Response.json({ ok: true });
}

/** Removes the theme tag. The tracks stay in the bank. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await ready();
  await db.delete(schema.trackThemes).where(eq(schema.trackThemes.themeId, id));
  await db.delete(schema.themes).where(eq(schema.themes.id, id));
  return Response.json({ ok: true });
}
