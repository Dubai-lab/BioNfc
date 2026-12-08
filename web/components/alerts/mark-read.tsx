"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { runAction } from "@/lib/client/run-action";
import { markAlertsRead } from "@/app/_actions/alerts";

export function MarkRead({ ids, label = "Mark read", variant = "ghost" }: { ids: string[] | "all"; label?: string; variant?: "ghost" | "outline" }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button size="sm" variant={variant} disabled={pending} onClick={() => start(async () => { if (await runAction(() => markAlertsRead(ids))) router.refresh(); })}>
      {label}
    </Button>
  );
}
