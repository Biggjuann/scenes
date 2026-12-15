import "server-only";
import { eq, inArray, and } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema, ready } from "@/lib/db";
import type { JobKind } from "@/lib/db/schema";

export async function createJob(kind: JobKind, input: Record<string, unknown>) {
  await ready();
  const id = nanoid(12);
  await db.insert(schema.jobs).values({ id, kind, status: "queued", progress: 0, input });
  return id;
}

export async function getJob(id: string) {
  await ready();
  const rows = await db.select().from(schema.jobs).where(eq(schema.jobs.id, id)).limit(1);
  return rows[0];
}

/** Queued or running renders, for the "render in progress" banner. */
export async function activeRenders() {
  await ready();
  return db
    .select({ id: schema.jobs.id, status: schema.jobs.status, progress: schema.jobs.progress, step: schema.jobs.step })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.kind, "render"), inArray(schema.jobs.status, ["queued", "running"])));
}
