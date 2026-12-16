import { z } from "zod";
import { RIGHTS_BASES } from "@/lib/rights";

const year = z.number().int().min(1000).max(3000).nullable().optional();
const text = (max: number) => z.string().trim().max(max).nullable().optional();

/** Fields a person can set on a track. Rights are checked separately by validateRights. */
export const TrackFields = z.object({
  kind: z.enum(["music", "ambience"]),
  title: z.string().trim().min(1).max(300),
  composer: text(300),
  performer: text(300),
  compositionYear: year,
  recordingYear: year,
  compositionCc0: z.boolean().optional(),
  rightsBasis: z.enum(RIGHTS_BASES),
  sourceUrl: z.string().trim().url().max(2000),
  licenceUrl: text(2000),
  evidenceNote: text(2000),
  checkedOn: text(10),
  hasVocals: z.boolean().optional(),
  themeIds: z.array(z.string()).max(50).optional(),
});
export type TrackFieldsInput = z.infer<typeof TrackFields>;

export function emptyToNull<T extends Record<string, unknown>>(o: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = typeof v === "string" && v.trim() === "" ? null : v;
  return out as T;
}
