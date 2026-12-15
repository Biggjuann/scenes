import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody, jsonError } from "@/lib/http";
import { SESSION_COOKIE, SESSION_TTL_S, createSessionToken, safeEqual } from "@/lib/session";

export const runtime = "nodejs";

const Body = z.object({ password: z.string().min(1).max(500) });

export async function POST(req: Request) {
  const { data, res } = await parseBody(req, Body);
  if (res) return res;

  const expected = process.env.APP_PASSWORD;
  if (!expected) return jsonError(400, "no password is set, so there is nothing to log in to");

  if (!safeEqual(data.password, expected)) {
    // Slow down guessing; there is only one account.
    await new Promise((r) => setTimeout(r, 800));
    return jsonError(401, "wrong password");
  }

  const out = NextResponse.json({ ok: true });
  out.cookies.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_S,
  });
  return out;
}
