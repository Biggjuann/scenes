import { readObject } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Proxy for small previews (stills, clips, loop masters, seam files) with
// Range support so video players can seek. Renders never come through here:
// they download from a presigned bucket URL.
const MAX_PROXY_BYTES = 500 * 1024 * 1024;

function parseRange(h: string | null): { start: number; end?: number } | null | "invalid" {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  if (m[1] === "") return "invalid"; // suffix ranges are not needed by players we serve
  const start = Number(m[1]);
  const end = m[2] === "" ? undefined : Number(m[2]);
  if (end !== undefined && end < start) return "invalid";
  return { start, end };
}

export async function GET(req: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key: parts } = await params;
  if (parts.some((p) => p === ".." || p === "." || p === "")) return new Response("bad key", { status: 400 });
  const key = parts.map(decodeURIComponent).join("/");
  if (/\/render\//.test(key)) return new Response("renders download from the bucket", { status: 403 });

  const range = parseRange(req.headers.get("range"));
  if (range === "invalid") return new Response("bad range", { status: 416 });

  try {
    const obj = await readObject(key, range ?? undefined);
    if (obj.size > MAX_PROXY_BYTES || obj.start > obj.end) {
      await obj.stream.cancel().catch(() => {});
      return obj.start > obj.end
        ? new Response("range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${obj.size}` } })
        : new Response("too large for the preview proxy", { status: 413 });
    }
    const headers: Record<string, string> = {
      "Content-Type": obj.contentType,
      "Accept-Ranges": "bytes",
      "Content-Length": String(obj.end - obj.start + 1),
      "Cache-Control": "private, max-age=3600",
    };
    if (range) {
      headers["Content-Range"] = `bytes ${obj.start}-${obj.end}/${obj.size}`;
      return new Response(obj.stream, { status: 206, headers });
    }
    return new Response(obj.stream, { status: 200, headers });
  } catch (err) {
    const e = err as { name?: string; code?: string; message?: string; $metadata?: { httpStatusCode?: number } };
    if (e.name === "NoSuchKey" || e.code === "ENOENT" || e.$metadata?.httpStatusCode === 404) {
      return new Response("not found", { status: 404 });
    }
    if (e.name === "InvalidRange" || e.$metadata?.httpStatusCode === 416) {
      return new Response("range not satisfiable", { status: 416 });
    }
    return new Response(`asset error: ${e.message ?? String(err)}`, { status: 500 });
  }
}
