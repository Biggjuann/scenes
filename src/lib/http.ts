import "server-only";
import { NextResponse } from "next/server";
import { z, ZodError, type ZodTypeAny } from "zod";

export function jsonError(status: number, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error, ...extra }, { status });
}

/** Parse a JSON body with zod. Returns either the data or a 400 response. */
export async function parseBody<T extends ZodTypeAny>(
  req: Request,
  schema: T,
): Promise<{ data: z.infer<T>; res?: undefined } | { data?: undefined; res: NextResponse }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { res: jsonError(400, "body must be JSON") };
  }
  try {
    return { data: schema.parse(raw) };
  } catch (e) {
    if (e instanceof ZodError) {
      return {
        res: jsonError(400, "invalid input", {
          issues: e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`),
        }),
      };
    }
    throw e;
  }
}
