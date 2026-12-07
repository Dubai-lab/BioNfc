import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_URL } from "@/lib/env";

let adminClient: SupabaseClient | undefined;

/**
 * Service-role client. BYPASSES RLS — server only (device API, admin actions
 * after an explicit role check, scheduled jobs). Never import from client code.
 */
export function getAdminSupabase(): SupabaseClient {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) throw new Error("SUPABASE_SECRET_KEY is not set in web/.env.local");
  adminClient ??= createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return adminClient;
}
