// Signed session cookie. Web Crypto only, so this runs in Edge middleware
// as well as in Node route handlers.

export const SESSION_COOKIE = "scenes_session";
export const SESSION_TTL_S = 30 * 24 * 60 * 60;

const enc = new TextEncoder();

function b64url(buf: ArrayBuffer) {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string) {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to at least 32 characters");
  return s;
}

export async function createSessionToken(nowS = Math.floor(Date.now() / 1000)) {
  const exp = nowS + SESSION_TTL_S;
  const payload = `v1.${exp}`;
  return `${payload}.${await hmac(secret(), payload)}`;
}

export async function verifySessionToken(token: string | undefined, nowS = Math.floor(Date.now() / 1000)) {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < nowS) return false;
  let expected: string;
  try {
    expected = await hmac(secret(), `${parts[0]}.${parts[1]}`);
  } catch {
    return false;
  }
  return safeEqual(expected, parts[2]);
}
