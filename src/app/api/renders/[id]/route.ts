import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema, ready } from "@/lib/db";
import { jsonError, parseBody } from "@/lib/http";
import { cancelRunningJob } from "@/lib/jobs/runner";
import { deleteAssets } from "@/lib/records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function load(id: string) {
  await ready();
  return (await db.select().from(schema.renders).where(eq(schema.renders.id, id)).limit(1))[0];
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const render = await load((await params).id);
  if (!render) return jsonError(404, "render not found");
  const job = render.jobId
    ? (await db.select().from(schema.jobs).where(eq(schema.jobs.id, render.jobId)).limit(1))[0]
    : null;
  return Response.json({ render, job });
}

const Patch = z.object({ pinned: z.boolean() });

/** Pin to keep a render past the retention period. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { data, res } = await parseBody(req, Patch);
  if (res) return res;
  const render = await load((await params).id);
  if (!render) return jsonError(404, "render not found");
  await db.update(schema.renders).set({ pinned: data.pinned }).where(eq(schema.renders.id, render.id));
  return Response.json({ ok: true });
}

/** Deletes the render, its bucket objects, and stops it if it is still running. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const render = await load((await params).id);
  if (!render) return jsonError(404, "render not found");
  if (render.jobId) {
    // Stop a queued job from starting, and a running one where it is.
    await db
      .update(schema.jobs)
      .set({ status: "error", error: "cancelled: render deleted" })
      .where(eq(schema.jobs.id, render.jobId));
    if (cancelRunningJob(render.jobId)) await new Promise((r) => setTimeout(r, 500));
  }
  await deleteAssets([render.assetId, render.tracklistAssetId]);
  await db.delete(schema.renders).where(eq(schema.renders.id, render.id));
  return Response.json({ ok: true });
}
