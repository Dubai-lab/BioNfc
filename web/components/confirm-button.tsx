"use client";

import { useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

/**
 * A button that asks before doing something. `typeToConfirm` adds a second check
 * (the user types a word), used for destructive actions such as emptying a sensor.
 */
export function ConfirmButton({
  children, title, description, confirmLabel, onConfirm, destructive, typeToConfirm, variant = "outline", size = "sm", disabled,
}: {
  children: React.ReactNode;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => Promise<boolean>;
  destructive?: boolean;
  typeToConfirm?: string;
  variant?: "outline" | "default" | "ghost" | "destructive";
  size?: "sm" | "default";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, start] = useTransition();
  const ready = !typeToConfirm || typed.trim().toUpperCase() === typeToConfirm.toUpperCase();

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTyped(""); }}>
      <DialogTrigger asChild>
        <Button variant={variant} size={size} disabled={disabled}>{children}</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild><div className="space-y-2">{description}</div></DialogDescription>
        </DialogHeader>
        {typeToConfirm && (
          <label className="grid gap-1.5 text-sm">
            Type <span className="font-mono font-medium">{typeToConfirm}</span> to confirm
            <Input value={typed} onChange={(e) => setTyped(e.target.value)} className="h-9 font-mono" autoComplete="off" />
          </label>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>Keep it</Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={!ready || pending}
            onClick={() => start(async () => { if (await onConfirm()) setOpen(false); })}
          >
            {pending && <Loader2 className="animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
