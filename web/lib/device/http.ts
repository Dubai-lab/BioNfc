import "server-only";
import { z, ZodError } from "zod";

/** Error with a stable machine code for the device: { error, code } */
export class DeviceError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }
}

/** Every response carries server_time (ISO UTC) so the device can keep its RTC in sync. */
export function reply(body: Record<string, unknown>, now: Date, status = 200): Response {
  return Response.json({ ...body, server_time: now.toISOString() }, { status, headers: { "Cache-Control": "no-store" } });
}

export function failure(code: string, error: string, status: number, now = new Date()): Response {
  return reply({ error, code }, now, status);
}

/** Wraps a handler: DeviceError → its status, bad JSON / zod → 400, anything else → 500 (logged). */
export async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DeviceError) return failure(err.code, err.message, err.status);
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      return failure("invalid_request", `${issue?.path.join(".") || "body"}: ${issue?.message ?? "invalid"}`, 400);
    }
    console.error("[device-api]", err);
    return failure("internal_error", "Server error. The device should retry or queue the event.", 500);
  }
}

export async function readBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new DeviceError("invalid_json", "Body must be JSON", 400);
  }
  return schema.parse(raw);
}
