import { z } from "zod";
import { asc, sql } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { newId } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await ready();
  const themes = await db
    .select({
      id: schema.themes.id,
      name: schema.themes.name,
      trackCount: sql<number>`(
        SELECT count(*)::int FROM track_themes tt JOIN tracks t ON t.id = tt.track_id
        WHERE tt.theme_id = "themes"."id" AND t.status = 'ready' AND t.kind = 'music'
      )`,
    })
    .from(schema.themes)
    .orderBy(asc(schema.themes.name));
  return Response.json({ themes });
}

const Body = z.object({ name: z.string().trim().min(1).max(80) });

export async function POST(req: Request) {
  const { data, res } = await parseBody(req, Body);
  if (res) return res;
  await ready();
  const id = newId();
  const r = await db.insert(schema.themes).values({ id, name: data.name }).onConflictDoNothing().returning();
  if (r.length === 0) return jsonError(409, "a theme with that name already exists");
  return Response.json({ id, name: data.name });
}
