import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { hashDeviceKey } from "@/lib/device-key";
import { getAdminSupabase } from "@/lib/supabase/admin";

/**
 * Device keys for the simulator. The browser never sees them:
 * - the seeded device's key comes from SIM_DEVICE_KEY in .env.local;
 * - a key the admin pastes for another device is checked against its stored hash and kept in an
 *   encrypted, httpOnly cookie (AES-256-GCM, key derived from the server secret).
 * The /api/sim/call route adds the key server-side before calling /api/device/*.
 */
const COOKIE = "sim_keys";

const cipherKey = () => {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) throw new Error("SUPABASE_SECRET_KEY is not set");
  return createHash("sha256").update(`biofrid-sim-cookie:${secret}`).digest();
};

function seal(data: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", cipherKey(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
}

function unseal(value: string | undefined): Record<string, string> {
  if (!value) return {};
  try {
    const raw = Buffer.from(value, "base64url");
    const d = createDecipheriv("aes-256-gcm", cipherKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
  } catch {
    return {}; // tampered or from another server secret: ignore
  }
}

/** Which device a key belongs to (by hash), or null. */
export async function deviceIdForKey(key: string): Promise<string | null> {
  const { data, error } = await getAdminSupabase().from("device_keys").select("device_id").eq("key_hash", hashDeviceKey(key)).maybeSingle();
  if (error) throw new Error(`key lookup: ${error.message}`);
  return data?.device_id ?? null;
}

let envDevice: { key: string; deviceId: string | null } | null = null;

/** device id → key, for every device the simulator can drive. */
export async function simKeys(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const envKey = process.env.SIM_DEVICE_KEY?.trim();
  if (envKey) {
    if (envDevice?.key !== envKey) envDevice = { key: envKey, deviceId: await deviceIdForKey(envKey) };
    if (envDevice.deviceId) out[envDevice.deviceId] = envKey;
  }
  const jar = await cookies();
  return { ...out, ...unseal(jar.get(COOKIE)?.value) };
}

async function writeCookie(data: Record<string, string>) {
  const jar = await cookies();
  if (Object.keys(data).length === 0) {
    jar.delete(COOKIE);
    return;
  }
  jar.set(COOKIE, seal(data), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 30 * 24 * 3600,
  });
}

/** Saves a pasted key after checking it belongs to `deviceId`. */
export async function rememberKey(deviceId: string, key: string): Promise<boolean> {
  if ((await deviceIdForKey(key)) !== deviceId) return false;
  const jar = await cookies();
  await writeCookie({ ...unseal(jar.get(COOKIE)?.value), [deviceId]: key.trim() });
  return true;
}

export async function forgetKey(deviceId: string) {
  const jar = await cookies();
  const { [deviceId]: _gone, ...rest } = unseal(jar.get(COOKIE)?.value);
  void _gone;
  await writeCookie(rest);
}
