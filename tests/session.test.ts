import { describe, it, expect, beforeAll } from "vitest";
import { createSessionToken, verifySessionToken, safeEqual } from "@/lib/session";

beforeAll(() => {
  process.env.SESSION_SECRET = "x".repeat(40);
});

describe("session cookie", () => {
  it("accepts its own token", async () => {
    expect(await verifySessionToken(await createSessionToken())).toBe(true);
  });
  it("rejects tampered, expired and foreign tokens", async () => {
    const t = await createSessionToken();
    const [v, exp, sig] = t.split(".");
    expect(await verifySessionToken(`${v}.${Number(exp) + 1}.${sig}`)).toBe(false);
    expect(await verifySessionToken(await createSessionToken(1000))).toBe(false);
    expect(await verifySessionToken(undefined)).toBe(false);
    expect(await verifySessionToken("garbage")).toBe(false);
    process.env.SESSION_SECRET = "y".repeat(40);
    expect(await verifySessionToken(t)).toBe(false);
    process.env.SESSION_SECRET = "x".repeat(40);
  });
  it("compares strings safely", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
