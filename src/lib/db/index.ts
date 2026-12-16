import "server-only";
import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { nanoid } from "nanoid";
import * as schema from "./schema";

// Connection setup is fully lazy: routes get imported during `next build`,
// before runtime env vars exist. Nothing connects until the first query.

let _pool: Pool | null = null;
let _db: NodePgDatabase<typeof schema> | null = null;
let _initPromise: Promise<void> | null = null;

export function getPool(): Pool {
  if (_pool) return _pool;
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set. Reference the Railway Postgres service's DATABASE_URL.");
  }
  _pool = new Pool({
    connectionString: url,
    max: 8,
    ssl: needsSsl(url) ? { rejectUnauthorized: false } : undefined,
  });
  return _pool;
}

function needsSsl(url: string) {
  if (process.env.PGSSLMODE === "disable") return false;
  if (url.includes("sslmode=disable")) return false;
  if (/\.railway\.internal/.test(url)) return false;
  if (/localhost|127\.0\.0\.1|\/var\/run|%2F/.test(url)) return false;
  return true;
}

const EPOCH = "BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint";

// Must match ./schema.ts. Every statement is idempotent so it can run on each boot.
const DDL = `
  CREATE TABLE IF NOT EXISTS presets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    still_prompt TEXT NOT NULL,
    motion_prompt TEXT NOT NULL,
    negative_prompt TEXT NOT NULL DEFAULT '',
    slots JSONB NOT NULL DEFAULT '{}'::jsonb,
    default_theme_id TEXT,
    ambience_track_id TEXT,
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS scenes (
    id TEXT PRIMARY KEY,
    preset_id TEXT,
    prompt TEXT NOT NULL DEFAULT '',
    motion_prompt TEXT NOT NULL DEFAULT '',
    still_asset_id TEXT,
    candidate_asset_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    status TEXT NOT NULL DEFAULT 'draft',
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    bytes BIGINT,
    width INTEGER,
    height INTEGER,
    fps REAL,
    duration_s REAL,
    meta JSONB,
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS clips (
    id TEXT PRIMARY KEY,
    scene_id TEXT NOT NULL,
    asset_id TEXT,
    position INTEGER NOT NULL,
    source TEXT NOT NULL,
    provider_endpoint TEXT,
    prompt TEXT,
    job_id TEXT,
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS loops (
    id TEXT PRIMARY KEY,
    scene_id TEXT NOT NULL,
    asset_id TEXT,
    seam_asset_id TEXT,
    clip_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    crossfade_s REAL NOT NULL,
    duration_s REAL,
    bitrate INTEGER,
    seam_score REAL,
    accepted BOOLEAN NOT NULL DEFAULT false,
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS themes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS tracks (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    composer TEXT,
    performer TEXT,
    composition_year INTEGER,
    recording_year INTEGER,
    rights_basis TEXT NOT NULL,
    source_url TEXT NOT NULL,
    licence_url TEXT,
    evidence_note TEXT,
    checked_on TEXT,
    has_vocals BOOLEAN NOT NULL DEFAULT false,
    duration_s REAL,
    loudness_lufs REAL,
    original_asset_id TEXT,
    normalized_asset_id TEXT,
    status TEXT NOT NULL DEFAULT 'ingesting',
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS track_themes (
    track_id TEXT NOT NULL,
    theme_id TEXT NOT NULL,
    PRIMARY KEY (track_id, theme_id)
  );
  CREATE TABLE IF NOT EXISTS renders (
    id TEXT PRIMARY KEY,
    loop_id TEXT NOT NULL,
    length_s INTEGER NOT NULL,
    track_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    ambience_track_id TEXT,
    music_vol REAL NOT NULL,
    ambience_vol REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    job_id TEXT,
    asset_id TEXT,
    tracklist_asset_id TEXT,
    bytes BIGINT,
    estimated_bytes BIGINT,
    pinned BOOLEAN NOT NULL DEFAULT false,
    expires_at BIGINT,
    created_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    step TEXT,
    input JSONB,
    output JSONB,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    started_at BIGINT,
    created_at ${EPOCH},
    updated_at ${EPOCH}
  );
  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY DEFAULT 1,
    retention_days INTEGER NOT NULL,
    default_length_s INTEGER NOT NULL,
    loop_maxrate TEXT NOT NULL,
    music_vol REAL NOT NULL,
    ambience_vol REAL NOT NULL,
    CHECK (id = 1)
  );
  -- Columns added after Phase 1 was deployed. Keep these idempotent.
  ALTER TABLE loops ADD COLUMN IF NOT EXISTS job_id TEXT;
  ALTER TABLE tracks ADD COLUMN IF NOT EXISTS composition_cc0 BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE tracks ADD COLUMN IF NOT EXISTS error TEXT;
  ALTER TABLE tracks ADD COLUMN IF NOT EXISTS job_id TEXT;
  ALTER TABLE tracks ALTER COLUMN status SET DEFAULT 'awaiting_file';
  ALTER TABLE scenes ADD COLUMN IF NOT EXISTS music JSONB;
  ALTER TABLE settings ADD COLUMN IF NOT EXISTS themes_seeded BOOLEAN NOT NULL DEFAULT false;

  CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at);
  CREATE INDEX IF NOT EXISTS idx_clips_scene ON clips(scene_id, position);
  CREATE INDEX IF NOT EXISTS idx_loops_scene ON loops(scene_id);
  CREATE INDEX IF NOT EXISTS idx_renders_loop ON renders(loop_id);
  CREATE INDEX IF NOT EXISTS idx_track_themes_theme ON track_themes(theme_id);
`;

async function ensureSchema() {
  const pool = getPool();
  await pool.query(DDL);
  // One row of defaults, seeded from env on first boot and edited in Settings after.
  await pool.query(
    `INSERT INTO settings (id, retention_days, default_length_s, loop_maxrate, music_vol, ambience_vol)
     VALUES (1, $1, 3600, $2, 1.0, 0.35)
     ON CONFLICT (id) DO NOTHING`,
    [Number(process.env.RETENTION_DAYS ?? 14), process.env.LOOP_MAXRATE ?? "6M"],
  );
  // The suggested starting themes, once per database.
  const { rows } = await pool.query("SELECT themes_seeded FROM settings WHERE id = 1");
  if (!rows[0]?.themes_seeded) {
    const names = ["Fireside classical", "Vintage jazz", "Christmas", "Rainy day piano", "Sleep"];
    for (const name of names) {
      await pool.query("INSERT INTO themes (id, name) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING", [
        nanoid(12),
        name,
      ]);
    }
    await pool.query("UPDATE settings SET themes_seeded = true WHERE id = 1");
  }
}

export async function ready() {
  _initPromise ??= ensureSchema().catch((e) => {
    _initPromise = null; // let the next caller retry, e.g. once Postgres is up
    throw e;
  });
  await _initPromise;
}

// Lazily resolves the drizzle instance so callers can `db.select()` freely.
export const db: NodePgDatabase<typeof schema> = new Proxy({} as NodePgDatabase<typeof schema>, {
  get(_target, prop) {
    _db ??= drizzle(getPool(), { schema });
    return Reflect.get(_db, prop, _db);
  },
});

export { schema };
