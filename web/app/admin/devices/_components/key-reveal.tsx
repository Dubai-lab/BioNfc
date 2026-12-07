"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Shows a device key once, with copy and the next steps. */
export function KeyReveal({ deviceKey }: { deviceKey: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3">
      <p className="rounded-md border border-late/40 bg-late/8 px-3 py-2 text-sm text-late">
        Copy this key now. It is shown only once; the server keeps only a fingerprint of it. If it is lost, create a new one.
      </p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 rounded-md border border-border bg-muted px-3 py-2 font-mono text-sm break-all select-all">{deviceKey}</code>
        <Button
          type="button"
          variant="outline"
          onClick={() => navigator.clipboard.writeText(deviceKey).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => setCopied(false))}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Switch the device on while holding no key. It opens the Wi-Fi network <span className="font-mono text-foreground">Attendance-Setup</span>.</li>
        <li>Connect a phone to it, choose the school Wi-Fi, and paste the server address and this key.</li>
        <li>The device shows <span className="font-mono text-foreground">Tap card or finger</span> and appears online here within a minute.</li>
      </ol>
    </div>
  );
}
