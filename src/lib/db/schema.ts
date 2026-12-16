import { pgTable, text, integer, jsonb, bigint, real, boolean, primaryKey } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Text ids from nanoid, epoch-second timestamps. The SQL in ./index.ts
// creates these tables on first use and must stay in step with this file.

const now = () => bigint("created_at", { mode: "number" }).notNull().default(sql`extract(epoch from now())::bigint`);

export const ASSET_KINDS = [
  "still",
  "clip",
  "loop",
  "seam",
  "track_original",
  "track_normalized",
  "render",
  "tracklist",
] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const JOB_KINDS = ["still", "clip", "loop", "ingest", "render"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const JOB_STATUSES = ["queued", "running", "done", "error"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const RIGHTS_BASES = ["pd_recording", "cc0_recording", "own_recording"] as const;
export type RightsBasis = (typeof RIGHTS_BASES)[number];

export type MusicChoice = {
  mode: "theme" | "tracks" | "none";
  themeId?: string | null;
  trackIds?: string[];
  ambienceTrackId?: string | null;
  musicVol?: number;
  ambienceVol?: number;
};

export const presets = pgTable("presets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  stillPrompt: text("still_prompt").notNull(),
  motionPrompt: text("motion_prompt").notNull(),
  negativePrompt: text("negative_prompt").notNull().default(""),
  slots: jsonb("slots").$type<Record<string, string>>().notNull().default({}),
  defaultThemeId: text("default_theme_id"),
  ambienceTrackId: text("ambience_track_id"),
  createdAt: now(),
});

export const scenes = pgTable("scenes", {
  id: text("id").primaryKey(),
  presetId: text("preset_id"),
  prompt: text("prompt").notNull().default(""),
  motionPrompt: text("motion_prompt").notNull().default(""),
  stillAssetId: text("still_asset_id"),
  candidateAssetIds: jsonb("candidate_asset_ids").$type<string[]>().notNull().default([]),
  /** The Music step's choices, saved as they change. */
  music: jsonb("music").$type<MusicChoice>(),
  status: text("status").notNull().default("draft"),
  createdAt: now(),
});

export const assets = pgTable("assets", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ASSET_KINDS }).notNull(),
  storageKey: text("storage_key").notNull(),
  bytes: bigint("bytes", { mode: "number" }),
  width: integer("width"),
  height: integer("height"),
  fps: real("fps"),
  durationS: real("duration_s"),
  meta: jsonb("meta").$type<Record<string, unknown>>(),
  createdAt: now(),
});

export const clips = pgTable("clips", {
  id: text("id").primaryKey(),
  sceneId: text("scene_id").notNull(),
  assetId: text("asset_id"),
  position: integer("position").notNull(),
  source: text("source", { enum: ["generated", "upload"] }).notNull(),
  providerEndpoint: text("provider_endpoint"),
  prompt: text("prompt"),
  jobId: text("job_id"),
  createdAt: now(),
});

export const loops = pgTable("loops", {
  id: text("id").primaryKey(),
  sceneId: text("scene_id").notNull(),
  assetId: text("asset_id"),
  seamAssetId: text("seam_asset_id"),
  clipIds: jsonb("clip_ids").$type<string[]>().notNull().default([]),
  crossfadeS: real("crossfade_s").notNull(),
  durationS: real("duration_s"),
  bitrate: integer("bitrate"),
  seamScore: real("seam_score"),
  accepted: boolean("accepted").notNull().default(false),
  jobId: text("job_id"),
  createdAt: now(),
});

export const themes = pgTable("themes", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: now(),
});

export const tracks = pgTable("tracks", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["music", "ambience"] }).notNull(),
  title: text("title").notNull(),
  composer: text("composer"),
  performer: text("performer"),
  compositionYear: integer("composition_year"),
  recordingYear: integer("recording_year"),
  rightsBasis: text("rights_basis", { enum: RIGHTS_BASES }).notNull(),
  sourceUrl: text("source_url").notNull(),
  licenceUrl: text("licence_url"),
  evidenceNote: text("evidence_note"),
  checkedOn: text("checked_on"),
  compositionCc0: boolean("composition_cc0").notNull().default(false),
  hasVocals: boolean("has_vocals").notNull().default(false),
  durationS: real("duration_s"),
  loudnessLufs: real("loudness_lufs"),
  originalAssetId: text("original_asset_id"),
  normalizedAssetId: text("normalized_asset_id"),
  /** awaiting_file, ingesting, ready or error */
  status: text("status").notNull().default("awaiting_file"),
  error: text("error"),
  jobId: text("job_id"),
  createdAt: now(),
});

export const trackThemes = pgTable(
  "track_themes",
  {
    trackId: text("track_id").notNull(),
    themeId: text("theme_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.trackId, t.themeId] })],
);

export const renders = pgTable("renders", {
  id: text("id").primaryKey(),
  loopId: text("loop_id").notNull(),
  lengthS: integer("length_s").notNull(),
  trackIds: jsonb("track_ids").$type<string[]>().notNull().default([]),
  ambienceTrackId: text("ambience_track_id"),
  musicVol: real("music_vol").notNull(),
  ambienceVol: real("ambience_vol").notNull(),
  status: text("status").notNull().default("queued"),
  jobId: text("job_id"),
  assetId: text("asset_id"),
  tracklistAssetId: text("tracklist_asset_id"),
  bytes: bigint("bytes", { mode: "number" }),
  estimatedBytes: bigint("estimated_bytes", { mode: "number" }),
  pinned: boolean("pinned").notNull().default(false),
  expiresAt: bigint("expires_at", { mode: "number" }),
  createdAt: now(),
});

export const jobs = pgTable("jobs", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: JOB_KINDS }).notNull(),
  status: text("status", { enum: JOB_STATUSES }).notNull(),
  progress: integer("progress").notNull().default(0),
  step: text("step"),
  input: jsonb("input").$type<Record<string, unknown>>(),
  output: jsonb("output").$type<Record<string, unknown>>(),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  startedAt: bigint("started_at", { mode: "number" }),
  createdAt: now(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull().default(sql`extract(epoch from now())::bigint`),
});

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  retentionDays: integer("retention_days").notNull(),
  defaultLengthS: integer("default_length_s").notNull(),
  loopMaxrate: text("loop_maxrate").notNull(),
  musicVol: real("music_vol").notNull(),
  ambienceVol: real("ambience_vol").notNull(),
  themesSeeded: boolean("themes_seeded").notNull().default(false),
});

export type Job = typeof jobs.$inferSelect;
export type Asset = typeof assets.$inferSelect;
export type Settings = typeof settings.$inferSelect;
export type Track = typeof tracks.$inferSelect;
