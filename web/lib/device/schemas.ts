import { z } from "zod";

/** Card UIDs: uppercase hex, 8–20 chars (4–10 bytes). Accepts lowercase / separators and normalises. */
export const cardUid = z
  .string()
  .transform((s) => s.replace(/[^0-9a-fA-F]/g, "").toUpperCase())
  .pipe(z.string().regex(/^[0-9A-F]{8,20}$/, "card UID must be 8–20 hex characters"));

const slot = z.coerce.number().int().min(1).max(3000);
const eventId = z.uuid("event_id must be a UUID");
const isoTime = z.iso.datetime({ offset: true }).transform((s) => new Date(s));

export const credentialSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("card"), value: cardUid }),
  z.object({ type: z.literal("fingerprint"), value: z.union([z.string(), z.number()]).transform(String).pipe(z.string().regex(/^\d{1,4}$/, "fingerprint value must be a slot number")) }),
]);

export const scanSchema = z.object({
  event_id: eventId,
  credential: credentialSchema,
  device_time: isoTime.optional(),
  keypad_input: z.string().max(8).optional(),
  duration_ms: z.number().int().min(0).max(120_000).optional(),
});

export const verifySchema = z.object({
  event_id: eventId,
  verify_token: z.string().min(8).max(100),
  fingerprint_slot: slot.nullable(),
  reason: z.enum(["timeout", "no_match", "sensor_error"]).optional(),
  duration_ms: z.number().int().min(0).max(120_000).optional(),
});

export const instructorActionSchema = z.object({
  event_id: eventId,
  fingerprint_slot: slot,
  action: z.enum(["set_checkout", "high_security", "close"]),
  value: z.string().max(8).optional(),
});

export const offlineEventSchema = z.object({
  event_id: eventId,
  kind: z.enum(["scan", "instructor_action"]).default("scan"),
  device_time: isoTime,
  credential: credentialSchema,
  keypad_input: z.string().max(8).optional(),
  action: z.enum(["set_checkout", "high_security", "close"]).optional(),
  value: z.string().max(8).optional(),
  device_result: z.string().max(40).optional(),
  duration_ms: z.number().int().min(0).max(120_000).optional(),
  verify: z
    .object({
      performed: z.boolean(),
      reasons: z.array(z.enum(["random", "rapid_tap", "flagged_card", "high_security", "forced", "offline_device"])).default([]),
      fingerprint_slot: slot.nullable().optional(),
      reason: z.enum(["timeout", "no_match", "sensor_error"]).optional(),
      duration_ms: z.number().int().min(0).max(120_000).optional(),
    })
    .optional(),
});

export const batchSchema = z.object({
  events: z.array(z.unknown()).min(1).max(200),
});

export const commandResultSchema = z.object({
  status: z.enum(["in_progress", "done", "failed"]),
  data: z.record(z.string(), z.unknown()).optional(),
  error: z.string().max(300).optional(),
});

export const heartbeatSchema = z.object({
  firmware: z.string().max(40).optional(),
  wifi_rssi: z.number().int().min(-127).max(0).optional(),
  sd_free_mb: z.number().int().min(0).optional(),
  stored_templates: z.number().int().min(0).max(3000).optional(),
  queue_length: z.number().int().min(0).optional(),
  uptime_s: z.number().int().min(0).optional(),
});

export type OfflineEventBody = z.infer<typeof offlineEventSchema>;
