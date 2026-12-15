import "server-only";
import type { Job, JobKind } from "@/lib/db/schema";

export type JobContext = {
  job: Job;
  /** Report progress 0-100 and a short step label. Writes are throttled. */
  update: (progress: number, step: string) => void;
  signal: AbortSignal;
};

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;

// Each phase registers its handlers here. A job kind with no handler stays
// queued until one exists.
export const handlers: Partial<Record<JobKind, JobHandler>> = {};
