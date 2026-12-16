import "server-only";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, unlink, writeFile, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { nanoid } from "nanoid";

// S3-compatible bucket (Cloudflare R2 here) with a local-disk fallback for
// development when S3_BUCKET is unset. Rules this module enforces:
//  - Large files move as streams; nothing reads a render into memory.
//  - Uploads use a multipart upload with 64 MB parts.
//  - Browsers and fal get presigned URLs; the app never streams a render.
// Stored keys include S3_KEY_PREFIX so this app never touches the UGC app's
// objects in a shared bucket.

const BUCKET = process.env.S3_BUCKET;
export const storageMode: "s3" | "fs" = BUCKET ? "s3" : "fs";
const PREFIX = process.env.S3_KEY_PREFIX ?? "scenes/";
const FS_ROOT = resolve(process.env.STORAGE_DIR ?? "./data/assets");
const PART_SIZE = 64 * 1024 * 1024;

let _s3: S3Client | null = null;
function s3(): S3Client {
  _s3 ??= new S3Client({
    endpoint: process.env.S3_ENDPOINT || undefined,
    region: process.env.S3_REGION || "auto",
    credentials:
      process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
        ? {
            accessKeyId: process.env.S3_ACCESS_KEY_ID,
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
          }
        : undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "1",
  });
  return _s3;
}

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  txt: "text/plain; charset=utf-8",
  json: "application/json",
};

export function contentTypeFor(key: string) {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return MIME[ext] ?? "application/octet-stream";
}

/** A fresh, unique key under the app prefix, e.g. scenes/render/abc123.mp4 */
export function newKey(folder: string, ext: string) {
  return `${PREFIX}${folder}/${nanoid(16)}.${ext.replace(/^\./, "")}`;
}

function fsPath(key: string) {
  const p = resolve(FS_ROOT, key);
  if (!p.startsWith(FS_ROOT + "/")) throw new Error("invalid key");
  return p;
}

/** Stream a local file into storage. Multipart, 64 MB parts, constant memory. */
export async function putFile(
  path: string,
  key: string,
  opts: { contentType?: string; onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
) {
  const total = (await stat(path)).size;
  if (storageMode === "s3") {
    const upload = new Upload({
      client: s3(),
      params: { Bucket: BUCKET, Key: key, Body: createReadStream(path), ContentType: opts.contentType ?? contentTypeFor(key) },
      partSize: PART_SIZE,
      queueSize: 2,
      leavePartsOnError: false,
    });
    if (opts.onProgress) {
      upload.on("httpUploadProgress", (p) => total && opts.onProgress!(Math.min(1, (p.loaded ?? 0) / total)));
    }
    const abort = () => void upload.abort();
    opts.signal?.addEventListener("abort", abort, { once: true });
    try {
      await upload.done();
    } finally {
      opts.signal?.removeEventListener("abort", abort);
    }
  } else {
    const dest = fsPath(key);
    await mkdir(dirname(dest), { recursive: true });
    await pipeline(createReadStream(path), createWriteStream(dest), { signal: opts.signal });
  }
  return { key, bytes: total };
}

/** Stream any readable (e.g. an HTTP upload) into storage without buffering it. */
export async function putStream(body: Readable, key: string, contentType = contentTypeFor(key)) {
  if (storageMode === "s3") {
    const upload = new Upload({
      client: s3(),
      params: { Bucket: BUCKET, Key: key, Body: body, ContentType: contentType },
      partSize: PART_SIZE,
      queueSize: 2,
      leavePartsOnError: false,
    });
    await upload.done();
  } else {
    const dest = fsPath(key);
    await mkdir(dirname(dest), { recursive: true });
    await pipeline(body, createWriteStream(dest));
  }
  return { key, bytes: (await headObject(key)) ?? 0 };
}

/** Small objects only (stills, tracklists, health probes). */
export async function putBuffer(buf: Buffer, key: string, contentType = contentTypeFor(key)) {
  if (storageMode === "s3") {
    await s3().send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: buf, ContentType: contentType }));
  } else {
    const dest = fsPath(key);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, buf);
  }
  return { key, bytes: buf.length };
}

/** Small objects only. */
export async function getBuffer(key: string): Promise<Buffer> {
  if (storageMode === "s3") {
    const obj = await s3().send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    if (!obj.Body) throw new Error("empty body");
    return Buffer.from(await obj.Body.transformToByteArray());
  }
  return readFile(fsPath(key));
}

/** Stream an object to a local path, e.g. a loop master into SCRATCH_DIR. */
export async function downloadToFile(key: string, path: string) {
  await mkdir(dirname(path), { recursive: true });
  if (storageMode === "s3") {
    const obj = await s3().send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    if (!obj.Body) throw new Error(`empty body for ${key}`);
    await pipeline(obj.Body as Readable, createWriteStream(path));
  } else {
    await pipeline(createReadStream(fsPath(key)), createWriteStream(path));
  }
}

/** Stream a URL (fal result, data: or file:) to a local path. */
export async function fetchUrlToFile(url: string, path: string) {
  await mkdir(dirname(path), { recursive: true });
  if (url.startsWith("file://")) {
    await pipeline(createReadStream(fileURLToPath(url)), createWriteStream(path));
    return;
  }
  if (url.startsWith("data:")) {
    const comma = url.indexOf(",");
    const isB64 = url.slice(5, comma).includes(";base64");
    const payload = url.slice(comma + 1);
    await writeFile(path, isB64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload)));
    return;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: ${res.status} ${url}`);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(path));
}

/** Size in bytes, or null when the object does not exist. */
export async function headObject(key: string): Promise<number | null> {
  try {
    if (storageMode === "s3") {
      const h = await s3().send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
      return h.ContentLength ?? 0;
    }
    return (await stat(fsPath(key))).size;
  } catch (e) {
    const err = e as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
    if (err.name === "NotFound" || err.code === "ENOENT" || err.$metadata?.httpStatusCode === 404) return null;
    throw e;
  }
}

/** Deletes an object. Missing keys are not an error. */
export async function deleteObject(key: string | null | undefined) {
  if (!key) return;
  if (storageMode === "s3") {
    await s3().send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
    return;
  }
  try {
    await unlink(fsPath(key));
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT") throw e;
  }
}

/**
 * A URL that serves the object without going through the app's password.
 * In fs mode there is no bucket, so this returns the app's own asset route,
 * which only works for the logged-in browser (fine for local development
 * with mock providers).
 */
export async function presignGet(
  key: string,
  opts: { expiresIn: number; downloadName?: string },
): Promise<string> {
  if (storageMode === "s3") {
    return getSignedUrl(
      s3(),
      new GetObjectCommand({
        Bucket: BUCKET,
        Key: key,
        ResponseContentDisposition: opts.downloadName
          ? `attachment; filename="${opts.downloadName.replace(/"/g, "")}"`
          : undefined,
      }),
      { expiresIn: opts.expiresIn },
    );
  }
  return `/api/assets/${key}`;
}

/** For the small-preview proxy: a byte range (or the whole object) as a web stream. */
export async function readObject(
  key: string,
  range?: { start: number; end?: number },
): Promise<{ stream: ReadableStream; size: number; start: number; end: number; contentType: string }> {
  const contentType = contentTypeFor(key);
  if (storageMode === "s3") {
    const rangeHeader = range ? `bytes=${range.start}-${range.end ?? ""}` : undefined;
    const obj = await s3().send(new GetObjectCommand({ Bucket: BUCKET, Key: key, Range: rangeHeader }));
    if (!obj.Body) throw new Error("empty body");
    // ContentRange looks like "bytes 0-99/1234"
    const total = obj.ContentRange ? Number(obj.ContentRange.split("/")[1]) : (obj.ContentLength ?? 0);
    const start = range?.start ?? 0;
    const end = start + (obj.ContentLength ?? total) - 1;
    return {
      stream: obj.Body.transformToWebStream(),
      size: total,
      start,
      end,
      contentType: obj.ContentType ?? contentType,
    };
  }
  const path = fsPath(key);
  const size = (await stat(path)).size;
  const start = range?.start ?? 0;
  const end = Math.min(range?.end ?? size - 1, size - 1);
  const stream = Readable.toWeb(createReadStream(path, { start, end })) as unknown as ReadableStream;
  return { stream, size, start, end, contentType };
}

export function fsStorageRoot() {
  return join(FS_ROOT);
}
