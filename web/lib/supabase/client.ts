"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/env";

let browserClient: SupabaseClient | undefined;

/** One browser client per tab; the session lives in cookies so refresh keeps you signed in. */
export function getBrowserSupabase(): SupabaseClient {
  browserClient ??= createBrowserClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  return browserClient;
}
