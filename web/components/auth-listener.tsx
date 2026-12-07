"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { getBrowserSupabase } from "@/lib/supabase/client";

/**
 * Keeps the signed-in session healthy across tab switches, minimise/restore and
 * other tabs signing out. Token refresh is silent: no redirect, no flicker.
 */
export function AuthListener() {
  const router = useRouter();
  const hiddenAt = useRef<number | null>(null);

  useEffect(() => {
    const supabase = getBrowserSupabase();
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") router.replace("/login");
    });

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt.current = Date.now();
        return;
      }
      // Back on the tab: make sure the token is fresh, and refresh server data if we were away a while.
      void supabase.auth.getSession();
      if (hiddenAt.current && Date.now() - hiddenAt.current > 60_000) router.refresh();
      hiddenAt.current = null;
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      sub.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router]);

  return null;
}
