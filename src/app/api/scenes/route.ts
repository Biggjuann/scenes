import { z } from "zod";
import { desc } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { parseBody } from "@/lib/http";
import { newId } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  presetId: z.string().optional(),
  prompt: z.string().max(4000).optional(),
});

// Phase 2: creates an empty scene for an uploaded MP4. Phase 4 adds presets,
// prompts and the still jobs.
export async function POST(req: Request) {
  const { data, res } = await parseBody(req, Body);
  if (res) return res;
  await ready();
  const id = newId();
  await db.insert(schema.scenes).values({ id, presetId: data.presetId ?? null, prompt: data.prompt ?? "" });
  return Response.json({ id });
}

export async function GET() {
  await ready();
  const scenes = await db.select().from(schema.scenes).orderBy(desc(schema.scenes.createdAt)).limit(100);
  return Response.json({ scenes });
}
