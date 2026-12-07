"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { getBrowserSupabase } from "@/lib/supabase/client";

export type LiveSource = { table: string; filter?: string };

/**
 * Re-renders the server page when any watched row changes (Supabase Realtime, RLS applies),
 * once the subscription is up, when the tab comes back into view, and after a reconnect. Bursts are merged into one refresh.
 */
export function LiveRefresh({ channel, sources }: { channel: string; sources: LiveSource[] }) {
  const router = useRouter();
  const key = JSON.stringify(sources);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const list = JSON.parse(key) as LiveSource[];
    const refresh = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), 250);
    };
    const db = getBrowserSupabase();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ch = db.channel(channel);
    for (const s of list) {
      ch = ch.on("postgres_changes", { event: "*", schema: "public", table: s.table, ...(s.filter ? { filter: s.filter } : {}) }, refresh);
    }
    // The first SUBSCRIBED also refreshes: a change made between the server render and the
    // subscription would otherwise be missed until the next one.
    let wasDown = true;
    ch.subscribe((status) => {
      if (status === "SUBSCRIBED" && wasDown) { wasDown = false; refresh(); }
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        wasDown = true;
        retry = setTimeout(() => ch.subscribe(), 3000);
      }
    });
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(retry);
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
      void db.removeChannel(ch);
    };
  }, [channel, key, router]);

  return null;
}
