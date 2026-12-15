// Runs the bucket code against any S3-compatible endpoint (moto, MinIO, R2).
// Skipped unless S3_TEST_ENDPOINT and S3_TEST_BUCKET are set.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, stat, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

const endpoint = process.env.S3_TEST_ENDPOINT;
const bucket = process.env.S3_TEST_BUCKET;

async function sha(path: string) {
  const h = createHash("sha256");
  for await (const c of createReadStream(path)) h.update(c);
  return h.digest("hex");
}

describe.skipIf(!endpoint || !bucket)("storage (S3 mode)", () => {
  let dir: string;
  let storage: typeof import("@/lib/storage");

  beforeAll(async () => {
    process.env.S3_BUCKET = bucket;
    process.env.S3_ENDPOINT = endpoint;
    process.env.S3_REGION ??= "auto";
    process.env.S3_ACCESS_KEY_ID ??= "test";
    process.env.S3_SECRET_ACCESS_KEY ??= "test";
    process.env.S3_FORCE_PATH_STYLE ??= "1";
    process.env.S3_KEY_PREFIX = "scenes-test/";
    storage = await import("@/lib/storage");
    dir = await mkdtemp(join(tmpdir(), "scenes-s3-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("multipart-uploads a 150 MB file, downloads it intact, presigns and deletes", async () => {
    expect(storage.storageMode).toBe("s3");
    const src = join(dir, "big.bin");
    const fh = await open(src, "w");
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 150; i++) {
      chunk.fill(i);
      await fh.write(chunk);
    }
    await fh.close();

    const key = storage.newKey("render", "mp4");
    expect(key.startsWith("scenes-test/render/")).toBe(true);
    const put = await storage.putFile(src, key);
    expect(put.bytes).toBe(150 * 1024 * 1024);
    expect(await storage.headObject(key)).toBe(150 * 1024 * 1024);

    const back = join(dir, "back.bin");
    await storage.downloadToFile(key, back);
    expect((await stat(back)).size).toBe(150 * 1024 * 1024);
    expect(await sha(back)).toBe(await sha(src));

    const url = await storage.presignGet(key, { expiresIn: 3600, downloadName: "out.mp4" });
    expect(url).toMatch(/X-Amz-Signature=/);
    const res = await fetch(url, { headers: { Range: "bytes=0-9" } });
    expect(res.status).toBe(206);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.alloc(10, 0));

    const r = await storage.readObject(key, { start: 1024 * 1024, end: 1024 * 1024 + 3 });
    expect(r.size).toBe(150 * 1024 * 1024);
    expect([r.start, r.end]).toEqual([1024 * 1024, 1024 * 1024 + 3]);
    const bytes = Buffer.from(await new Response(r.stream).arrayBuffer());
    expect(bytes).toEqual(Buffer.alloc(4, 1));

    await storage.deleteObject(key);
    expect(await storage.headObject(key)).toBeNull();
  });
});
