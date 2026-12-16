import "server-only";
import { eq } from "drizzle-orm";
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
