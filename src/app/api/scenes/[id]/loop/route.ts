import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { createJob } from "@/lib/jobs";
import { wakeRunner } from "@/lib/jobs/runner";
import { getAssets, newId } from "@/lib/records";
import { defaultCrossfade } from "@/lib/media/loop";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({
  /** Clip order. Defaults to the latest upload alone, else every generated clip in position order. */
  clipIds: z.array(z.string()).min(1).max(6).optional(),
  /** Seconds. 0.5 for clips with the still at both ends; 1.0 to 1.5 for uploads. */
  crossfadeS: z.number().min(0.25).max(1.5).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: sceneId } = await params;
  const { data, res } = await parseBody(req, Body);
  if (res) return res;
  await ready();

  const all = await db.select().from(schema.clips).where(eq(schema.clips.sceneId, sceneId)).orderBy(asc(schema.clips.position));
  if (all.length === 0) return jsonError(400, "this scene has no clips yet");

  let chosen;
  if (data.clipIds) {
    chosen = data.clipIds.map((id) => all.find((c) => c.id === id));
    if (chosen.some((c) => !c)) return jsonError(400, "a clip id does not belong to this scene");
  } else {
    const uploads = all.filter((c) => c.source === "upload");
    chosen = uploads.length ? [uploads[uploads.length - 1]] : all.filter((c) => c.source === "generated");
  }
  const clips = chosen as (typeof all)[number][];
  if (clips.some((c) => !c.assetId)) return jsonError(400, "every clip must finish generating first");
  if (clips.length > 1 && clips.some((c) => c.source === "upload")) {
    return jsonError(400, "an uploaded MP4 makes a loop on its own");
  }

  const assets = await getAssets(clips.map((c) => c.assetId!));
  const shortest = Math.min(...assets.map((a) => a.durationS ?? 0));
  const source = clips[0].source as "generated" | "upload";
  const crossfadeS = data.crossfadeS ?? defaultCrossfade(source, shortest);
  if (crossfadeS > shortest / 4) {
    return jsonError(400, `a ${crossfadeS}s crossfade is more than a quarter of the shortest clip (${shortest.toFixed(1)}s)`);
  }

  const loopId = newId();
  await db.insert(schema.loops).values({ id: loopId, sceneId, clipIds: clips.map((c) => c.id), crossfadeS });
  const jobId = await createJob("loop", { loopId });
  await db.update(schema.loops).set({ jobId }).where(eq(schema.loops.id, loopId));
  wakeRunner();
  return Response.json({ loopId, jobId, crossfadeS });
}
