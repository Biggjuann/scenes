import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/session";

// The password gate is optional. With APP_PASSWORD unset, every route is open.
// With it set, every page and API route needs the session cookie, except
// login and health.
const PUBLIC = new Set(["/login", "/api/login", "/api/health"]);

export async function middleware(req: NextRequest) {
  if (!process.env.APP_PASSWORD) return NextResponse.next();

  const { pathname, search } = req.nextUrl;
  if (PUBLIC.has(pathname)) return NextResponse.next();

  if (await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "login required" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Skip Next's own static files, and /api/upload/*: middleware would copy
  // the whole upload into memory. Those routes call requireSession() instead.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/upload/).*)"],
};
