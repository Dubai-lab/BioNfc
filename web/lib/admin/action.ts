import "server-only";
import { ZodError } from "zod";
import { getCurrentProfile } from "@/lib/auth";
import { getAdminSupabase } from "@/lib/supabase/admin";
import type { Profile } from "@/lib/types";

/** What every admin server action returns; the client shows `error` / `message` in a toast. */
export type ActionResult<T = undefined> = { ok: true; message?: string; data?: T } | { ok: false; error: string };

export class ActionError extends Error {}

/** The signed-in user if their role is allowed, or an ActionError. Server actions are public endpoints, so every one calls this first. */
export async function requireActor(roles: Profile["role"][]): Promise<Profile> {
  const p = await getCurrentProfile();
  if (!p || !p.active) throw new ActionError("Your session has ended. Sign in again.");
  if (!roles.includes(p.role)) throw new ActionError(roles.length === 1 && roles[0] === "admin" ? "Only an administrator can do this." : "You are not allowed to do this.");
  if (p.must_change_password) throw new ActionError("Choose a new password first.");
  return p;
}

export const requireAdminActor = () => requireActor(["admin"]);

/** Runs an action body and turns known failures into { ok: false, error } (unknown ones are logged). */
export async function actAs<T>(roles: Profile["role"][], label: string, body: (actor: Profile) => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    const actor = await requireActor(roles);
    return await body(actor);
  } catch (err) {
    if (err instanceof ActionError) return { ok: false, error: err.message };
    if (err instanceof ZodError) {
      const i = err.issues[0];
      return { ok: false, error: i ? `${i.message}${i.path.length ? ` (${i.path.join(".")})` : ""}` : "Check the form." };
    }
    console.error(`[action:${label}]`, err);
    return { ok: false, error: "Something went wrong on the server. Nothing was changed; try again." };
  }
}

/** Admin-only action (every page under /admin). */
export const act = <T,>(label: string, body: (actor: Profile) => Promise<ActionResult<T>>) => actAs(["admin"], label, body);

/** Postgres error → readable sentence (unique violations name the field). */
export function dbError(e: { code?: string; message: string; details?: string | null }, what: Record<string, string> = {}): never {
  if (e.code === "23505") {
    const field = Object.keys(what).find((k) => e.message.includes(k) || e.details?.includes(k));
    throw new ActionError(field ? what[field] : "That value is already used by another record.");
  }
  if (e.code === "23503") throw new ActionError("This record is still used elsewhere, so it can't be removed.");
  if (e.code === "23514") throw new ActionError("One of the values is outside the allowed range.");
  throw new Error(e.message);
}

/** Devices re-download /config when roster_version changes. null = every device. */
export async function bumpRoster(deviceId: string | null = null) {
  const { error } = await getAdminSupabase().rpc("bump_roster", { p_device: deviceId });
  if (error) throw new Error(`bump roster: ${error.message}`);
}
