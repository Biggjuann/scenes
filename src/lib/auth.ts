import "server-only";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/session";

/**
 * Upload routes skip middleware (it would buffer the whole body in memory),
 * so they check the session themselves. Returns a 401 response, or null if
 * the request may proceed.
 */
export async function requireSession(req: Request): Promise<Response | null> {
  if (!process.env.APP_PASSWORD) return null;
  const cookie = req.headers.get("cookie") ?? "";
  const m = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(cookie);
  if (await verifySessionToken(m ? decodeURIComponent(m[1]) : undefined)) return null;
  return Response.json({ error: "login required" }, { status: 401 });
}
