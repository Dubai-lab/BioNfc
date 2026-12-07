import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { getServerSupabase } from "@/lib/supabase/server";
import { ROLE_HOME, type Profile, type Role } from "@/lib/types";

/** The signed-in user's profile, or null. Cached per request. */
export const getCurrentProfile = cache(async (): Promise<Profile | null> => {
  const supabase = await getServerSupabase();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select("id, role, full_name, email, phone, active, must_change_password")
    .eq("id", auth.user.id)
    .maybeSingle();
  if (error) throw new Error(`Could not load your profile: ${error.message}`);
  return (data as Profile | null) ?? null;
});

/**
 * Guard for a role's area. Redirects to /login when signed out, to the
 * password page while a temporary password is still in use, and to the
 * user's own area when the role does not match.
 */
export async function requireRole(role: Role): Promise<Profile> {
  const profile = await getCurrentProfile();
  if (!profile || !profile.active) redirect("/login");
  if (profile.must_change_password) redirect("/account/password?first=1");
  if (profile.role !== role) redirect(ROLE_HOME[profile.role]);
  return profile;
}

export async function requireSignedIn(): Promise<Profile> {
  const profile = await getCurrentProfile();
  if (!profile || !profile.active) redirect("/login");
  return profile;
}
