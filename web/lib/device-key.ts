import { createHash, randomBytes } from "node:crypto";

/** Device API keys: shown once, stored as sha256 only. Format: bfd_<48 hex>. */
export function generateDeviceKey() {
  const key = `bfd_${randomBytes(24).toString("hex")}`;
  return { key, hash: hashDeviceKey(key), prefix: key.slice(0, 10) };
}

export const hashDeviceKey = (key: string) => createHash("sha256").update(key.trim()).digest("hex");
