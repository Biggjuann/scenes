import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { parseBody } from "@/lib/http";
import { getSettings } from "@/lib/records";
import { MAX_LENGTH_S, MIN_LENGTH_S } from "@/lib/media/render";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { themesSeeded: _ignored, ...settings } = await getSettings();
  return Response.json({ settings });
}

const Patch = z.object({
  retentionDays: z.number().int().min(1).max(365).optional(),
  defaultLengthS: z.number().int().min(MIN_LENGTH_S).max(MAX_LENGTH_S).optional(),
  loopMaxrate: z.string().regex(/^\d+(\.\d+)?[kKmM]$/).optional(),
  musicVol: z.number().min(0).max(2).optional(),
  ambienceVol: z.number().min(0).max(2).optional(),
});

export async function PATCH(req: Request) {
  const { data, res } = await parseBody(req, Patch);
  if (res) return res;
  await getSettings();
  if (Object.keys(data).length) await db.update(schema.settings).set(data).where(eq(schema.settings.id, 1));
  return Response.json({ settings: await getSettings() });
}
