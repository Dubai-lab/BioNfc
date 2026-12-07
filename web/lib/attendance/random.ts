import { randomInt, randomUUID } from "node:crypto";
import type { Deps } from "./types";

/**
 * Production dependencies for the engine: a cryptographically secure, unpredictable
 * random source (never time-based or sequential — section 6.4) and UUIDs.
 */
export const liveDeps: Deps = {
  randomInt: (max: number) => randomInt(max),
  newId: () => randomUUID(),
};
