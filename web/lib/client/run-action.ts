"use client";

import { toast } from "sonner";

type Result = { ok: true; message?: string } | { ok: false; error: string };

/** Calls a server action, shows the outcome as a toast, and returns whether it worked. */
export async function runAction(fn: () => Promise<Result>, success?: string): Promise<boolean> {
  try {
    const r = await fn();
    if (!r.ok) {
      toast.error(r.error);
      return false;
    }
    if (r.message ?? success) toast.success(r.message ?? success);
    return true;
  } catch {
    toast.error("Could not reach the server. Check your connection and try again.");
    return false;
  }
}
