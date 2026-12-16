# Scenes

A single-user web app that turns a scene idea into a long, seamlessly looping
ambient video with music. The build spec lives with the owner. Phase reports
are in `docs/`.

**Status:** Phase 3 (music bank). On top of Phase 2's loop and render core, you can keep a bank of
public-domain and CC0 music and ambience, sorted into themes, and render with a shuffled theme or
chosen tracks, an ambience bed and a tracklist file.

**No login by default.** With `APP_PASSWORD` unset, anyone who has the URL can
use the app, including starting paid fal generations and deleting renders.
Set `APP_PASSWORD` and `SESSION_SECRET` at any time to turn the gate on.

## Run locally

Needs Node 22, ffmpeg and a Postgres database.

```bash
cp .env.example .env.local   # set DATABASE_URL (APP_PASSWORD is optional)
npm install
npm run dev
```

If `S3_BUCKET` is unset, files are stored under `./data/assets`. With
`USE_MOCK_PROVIDERS=1`, or with no `FAL_KEY`, no fal calls are made.

```bash
npm test                     # unit tests
S3_TEST_ENDPOINT=http://localhost:9000 S3_TEST_BUCKET=test npm test   # also run the bucket tests against MinIO/moto/R2
```

## Deploy on Railway

1. Create a Railway project that deploys from this repository. `railway.json`
   sets the Dockerfile build, the `/api/health` check, restart on failure and one replica.
2. Add a Postgres service. On the web service, set
   `DATABASE_URL=${{Postgres.DATABASE_URL}}`.
3. Bucket: this app uses the **Cloudflare R2** bucket the UGC app already has.
   Set `S3_BUCKET`, `S3_ENDPOINT` (`https://<account>.r2.cloudflarestorage.com`),
   `S3_REGION=auto`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Every key
   this app writes starts with `S3_KEY_PREFIX` (default `scenes/`), so it never
   touches the UGC app's objects. Give the R2 token read, write and delete access.
4. Set `FAL_KEY` and the remaining variables from `.env.example`. To require a
   login, also set `APP_PASSWORD` and `SESSION_SECRET` (`openssl rand -hex 32`).
5. Generate a public domain. Leave the service at one replica.

### Phase 1 check

- With `APP_PASSWORD` set, opening the domain redirects to `/login`, and every
  API route except `/api/health` returns 401 without the session cookie. With it
  unset, the app opens directly.
- `GET /api/health` returns `"ok": true`, with these checks:
  - `database`
  - `bucket` (a write, read-back and delete of a small object)
  - `ffmpeg` (version)
  - `scratch` (free space in `SCRATCH_DIR`)

  It always returns HTTP 200, so a bad bucket setting doesn't block the deploy
  that shows you the problem. Read `ok` for the result.

## Music bank

Open **Music bank** to add tracks one at a time: fill in the rights fields, then upload the audio.
The form refuses a track whose rights don't pass:

- Basis must be `pd_recording`, `cc0_recording` or `own_recording`, and a source URL is always required.
- A public-domain recording needs a composition year of at most this year − 96 and a recording year of at most this year − 101. The years are checked when you save, so the window moves each January.
- Ambience tracks skip the composition test.

Each upload is normalized to −16 LUFS (two-pass loudnorm), given short fades and stored as 48 kHz stereo FLAC.
The original file is kept for download.

To add many tracks, list them in `music/manifest.json` (see `music/manifest.example.json`) with a
`downloadUrl` for each, then run:

```bash
SCENES_URL=https://<your-app-domain> npm run seed:music
```

Add `APP_PASSWORD=...` only if the login gate is on. The script creates missing themes, skips tracks
already in the bank, and replaces earlier failed attempts. The manifest ships empty.

Each render with music also gets a `tracklist.txt` with the start time, title, composer, performer, year
and source URL of every track, plus the ambience credit.

## Layout

| Path | What |
|---|---|
| `src/middleware.ts` | Optional password gate (only when `APP_PASSWORD` is set): every route except `/login`, `/api/login` and `/api/health` |
| `src/lib/session.ts` | HMAC-signed session cookie (Web Crypto, so it runs in Edge middleware) |
| `src/lib/db/` | Drizzle schema and SQL that creates the eleven tables on first use |
| `src/lib/storage.ts` | Bucket access: streaming multipart upload (64 MB parts), presigned URLs, ranged reads, local-disk fallback |
| `src/lib/jobs/` | Job queue in Postgres. The runner allows three generation jobs and one render at a time, and re-queues interrupted jobs on boot (up to 3 attempts) |
| `src/instrumentation.ts` | Starts the runner and wipes `SCRATCH_DIR` on boot |
| `src/lib/ffmpeg.ts` | Runs the system `ffmpeg` and `ffprobe` directly |
| `src/lib/media/` | The spec's ffmpeg commands as pure argument builders: loop master, multi-clip join, seam preview and score, loudnorm, playlist, final render, tracklist, size estimate |
| `src/lib/jobs/loopJob.ts`, `renderJob.ts` | Background loop builds and renders |
| `src/lib/rights.ts` | Rights rules for the music bank, shared by the form and the API |
| `src/lib/jobs/ingestJob.ts`, `src/lib/media/ingest.ts` | Track ingest: probe, normalize, measure loudness, store the FLAC |
| `scripts/seed-music.mjs`, `music/` | Bulk loader and its manifest |
| `src/app/api/upload/` | Raw-body uploads, streamed to scratch, probed, then sent to the bucket. Outside middleware so a 500 MB body is never buffered |

### Tests

`npm test` runs every ffmpeg command in the spec on generated clips and checks exact frame counts. Add `FULL=1` to
also render the Phase 2 check: an 8-second clip becomes a 1-hour MP4 with exactly 108,000 frames.
The music tests check ingest loudness, the rights rules, playlist order and that tracklist start times line
up with the track boundaries in the rendered audio.
