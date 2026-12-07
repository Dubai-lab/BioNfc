"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Paste a device key once; the server checks it against the stored hash and keeps it in an encrypted cookie. */
export function KeyForm({ deviceId, deviceName }: { deviceId: string; deviceName: string }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/sim/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_id: deviceId, key }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? "Could not save the key");
        return;
      }
      toast.success(`The simulator can now act as ${deviceName}`);
      setKey("");
      router.refresh();
    } catch {
      toast.error("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-xl rounded-md border border-border bg-card p-5">
      <h2 className="font-medium">Device key needed</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        To act as <strong>{deviceName}</strong>, paste the key that was shown when the device was created. It is checked against
        the stored hash and kept on the server side in an encrypted cookie; this page never reads it back.
      </p>
      <div className="mt-4 flex gap-2">
        <Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="bfd_…" className="font-mono text-xs" autoComplete="off" aria-label="Device key" />
        <Button type="submit" disabled={busy || key.trim().length < 10}>{busy ? "Checking…" : "Use key"}</Button>
      </div>
    </form>
  );
}
