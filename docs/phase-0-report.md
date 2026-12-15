# Phase 0 report: read and report

Read on 15 December 2026, before any code was written. This covers the build spec, `Biggjuann/influential` at branch `claude/ai-influencer-generator-juPVJ` (commit `92322a1`), and the fal docs (`llms.txt`) for the loop and still endpoints.

## 1. The change table against the code

Every row in the spec's "What must change" table still matches the code.

| Spec claim | Where in `influential` | Holds? |
|---|---|---|
| `generateVideo` sends only `image_url` and `prompt` | `src/lib/providers/fal.ts` `falVideo` | Yes |
| `generateVideo` ignores `durationSec` and returns the requested value with a default size | Same place. It returns `720x1280`, a portrait default | Yes |
| Default endpoints are LTX, Kling 1.6 standard and Wan Pro | `ENDPOINTS.videoI2V` | Yes |
| `persistFromFile` reads the whole file into memory | `storage.ts` uses `readFile`. `persistFromUrl` also buffers the whole download | Yes |
| Assets are served by proxy and fal fetches them from the public domain | `/api/assets/[...path]` plus `publicUrl.ts` (`RAILWAY_PUBLIC_DOMAIN`) | Yes |
| On boot, unfinished jobs are marked as errors | `db/index.ts` `ensureSchema` sweep | Yes |
| Jobs start as un-awaited promises inside API routes | `void (async () => runJob(...))()` in `api/videos`, `api/images` and others | Yes |
| `sharp` is imported but missing from `package.json` | `normalizeImage.ts` imports it and `package.json` doesn't list it | Yes |

The "What the existing code provides" list is accurate too: the `MediaProvider` interface, the fal wrapper with its timeout and readable 422 errors, the S3 store with its local-disk fallback, the `jobs` table, the lazy Postgres pool, and the Dockerfile plus `railway.json` with `/api/health`.

## 2. Differences the spec doesn't mention

1. **The ffmpeg version.** The Dockerfile uses `node:22-bookworm-slim`, and Debian bookworm installs **ffmpeg 5.1**. The spec's commands were tested on **ffmpeg 6.1**, and its frame-count guarantees depend on that. **Proposal:** build on `node:22-trixie-slim`, whose Debian 13 base installs ffmpeg 7.1. The Phase 2 tests would then confirm the exact frame counts on that version. *(Needs your OK.)*
2. **`/api/assets` has no Range support.** The spec asks for Range support on the preview proxy, and the current route always returns the whole object. That makes seeking in the preview players unreliable. I'll add it.
3. **Storage has no presigning or multipart upload.** I'll add `@aws-sdk/s3-request-presigner` and `@aws-sdk/lib-storage` (64 MB parts) as new dependencies. `S3_PUBLIC_URL` and `PUBLIC_BASE_URL` become unused because fal gets presigned URLs, so I'll drop both.
4. **`normalizeKeyframe` can't be copied as is.** It fetches the image over the public domain, which fails behind the password gate. It also takes an `influencerId`, and on any failure it quietly returns the original URL. I'll keep its sharp cover-crop logic, read the image straight from storage, normalize to 1920x1080 and **fail loudly** on error.
5. **The mock provider differs from the spec.** It returns 1x1 PNG data-URL stills and a 2-second hot-pink 720x1280 clip made with `ffmpeg-static`, then reports that clip as 5 seconds long. The spec wants a bundled still and a `testsrc2` clip from system ffmpeg, so I'll rewrite the mock. Also, `getProvider()` silently switches to the mock when `FAL_KEY` is missing. I'll keep that fallback but show it in `/api/health`.
6. **The UGC app has no login, middleware or instrumentation.** I'll build all three new. Next middleware runs on the Edge runtime, so the session cookie's HMAC has to use Web Crypto rather than `node:crypto`.
7. **Schema style.** The UGC app declares tables twice: once in a Drizzle schema and again as raw `CREATE TABLE IF NOT EXISTS` SQL in `ensureSchema`. I'll follow the same pattern for the eleven tables. `jobs` drops `influencer_id` and gains `attempts` and `started_at`.
8. **The flux-pro ultra endpoint has no `negative_prompt`, and its output has no width or height.** The existing code falls back to 1344x768, which is wrong for ultra, but that doesn't matter because the chosen still is measured by sharp and normalized anyway. Each preset's `negative_prompt` will be added to the prompt text as an "Avoid: …" clause.
9. **Railway.** I can't create the Railway project or bucket from this session. You'll need to do Phase 1's Railway setup steps 1 to 7. I'll write the code and `.env.example` so it's ready to connect.

## 3. Loop endpoint docs, re-read today

`fal-ai/kling-video/o1/standard/image-to-video`, from its `llms.txt`:

- Inputs: `prompt` (required), `start_image_url` (required: 300px minimum, aspect ratio 0.4 to 2.5, 50 MB maximum), `end_image_url` (optional), `duration` (a string enum from `"3"` to `"10"`, default `"5"`) and `enable_safety_checker` (default `true`).
- The prompt refers to the start frame as `@Image1` and the end frame as `@Image2`.
- There's **no** `aspect_ratio`, `negative_prompt` or `cfg_scale` input. Output size follows the start image, so it gets probed.
- Output: `video.url` (plus `file_name`, `file_size` and `content_type`). It reports no width, height, fps or duration.
- Price: **$0.084 per second**, which matches the spec's `FAL_LOOP_PRICE_PER_SEC`.

`fal-ai/flux-pro/v1.1-ultra`: `prompt`, `num_images` (1 to 4), `aspect_ratio` (default `"16:9"`), `seed`, `output_format` (`jpeg`/`png`), `safety_tolerance`, `enhance_prompt` and `raw`. Output: `images[].url` and `seed`. Price: $0.06 per image, so four stills cost $0.24.

## 4. Proposed field mapping

There's one mapping object per endpoint, stored in `src/lib/providers/fal.ts`:

```ts
// VideoGenInput gains: endImageUrl?: string
const LOOP_MAPPING = {
  endpoint: env.FAL_ENDPOINT_VIDEO_LOOP ?? "fal-ai/kling-video/o1/standard/image-to-video",
  toInput: (i: VideoGenInput) => ({
    start_image_url: i.imageUrl,                    // presigned still, valid for 1 hour
    end_image_url:   i.endImageUrl ?? i.imageUrl,   // the same still
    prompt:          i.prompt,                      // see the template below
    duration:        String(clamp(Math.round(i.durationSec), 3, 10)), // "10" by default
  }),
  fromOutput: (d: { video: { url: string } }) => ({ videoUrl: d.video.url }),
  // width, height, fps and duration come from ffprobe on the downloaded file, never from fal
};

const STILL_MAPPING = {
  endpoint: env.FAL_ENDPOINT_FLUX_PRO ?? "fal-ai/flux-pro/v1.1-ultra",
  toInput: (i: ImageGenInput) => ({
    prompt: withNegative(i.prompt, i.negativePrompt),  // "… Avoid: …"
    aspect_ratio: "16:9",
    num_images: Math.min(i.count ?? 4, 4),
    output_format: "jpeg",
    seed: i.seed,
  }),
  fromOutput: (d: { images: { url: string }[]; seed: number }) => d.images.map(x => x.url),
};
```

Motion prompt template, with the spec's four prompt rules appended:

> `{preset or free-text motion}. The video starts on @Image1 and ends on @Image2, which are the same frame, so the motion returns exactly to its starting state.` + the rules

`enable_safety_checker` stays at its default.

## 5. Decisions needed before Phase 1

The spec lists five open questions. Two of them affect Phase 1, and I've added one of my own:

1. **Base image / ffmpeg version.** Use `node:22-trixie-slim` (ffmpeg 7.1)? *(Recommended.)*
2. **Bucket.** Use a Railway Storage Bucket, as the spec's architecture assumes, or the existing R2 bucket? The code works with either, because it's configured by the `S3_*` variables.
3. **Repository name.** This session is working in `biggjuann/scenes`. Unless you say otherwise, I'll build the app here.

The other three spec questions (YouTube, 4K, repeat vs. shuffle) don't block v1. The spec's defaults stand: a shuffled theme or a single track, and 1080p.
