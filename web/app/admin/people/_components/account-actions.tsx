"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/confirm-button";
import { Panel } from "@/components/stat";
import { runAction } from "@/lib/client/run-action";
import { deletePerson, issueTempPassword, setPersonActive } from "../actions";

export function AccountActions({ id, firstName, active, self }: { id: string; firstName: string; active: boolean; self: boolean }) {
  const router = useRouter();
  const [temp, setTemp] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (self) {
    return (
      <Panel title="Account">
        <p className="px-4 py-4 text-sm text-muted-foreground">This is your own account. Change your password from the menu at the top right.</p>
      </Panel>
    );
  }

  return (
    <Panel title="Account">
      <div className="space-y-4 px-4 py-4">
        <div>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || !active}
            onClick={() =>
              start(async () => {
                const r = await issueTempPassword(id).catch(() => null);
                if (await runAction(async () => r ?? { ok: false, error: "Could not reach the server." })) setTemp(r && r.ok ? r.data!.tempPassword : null);
              })
            }
          >
            {pending && <Loader2 className="animate-spin" />}New temporary password
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">For a forgotten password when email isn&apos;t an option. {firstName} must change it at next sign-in.</p>
          {temp && <p className="mt-2 inline-block rounded-md border border-border bg-muted px-3 py-1.5 font-mono tracking-wide select-all">{temp}</p>}
        </div>

        <div className="flex flex-wrap gap-2 border-t border-border/70 pt-4">
          {active ? (
            <ConfirmButton
              title={`Disable ${firstName}'s account?`}
              description={<p>{firstName} is signed out, can&apos;t sign in, and their card and fingerprint stop working on the devices. Attendance history is kept. You can enable the account again later.</p>}
              confirmLabel="Disable account"
              destructive
              onConfirm={() => runAction(() => setPersonActive(id, false)).then((ok) => (ok && router.refresh(), ok))}
            >
              Disable account
            </ConfirmButton>
          ) : (
            <Button size="sm" disabled={pending} onClick={() => start(async () => { if (await runAction(() => setPersonActive(id, true))) router.refresh(); })}>
              Enable account
            </Button>
          )}
          <ConfirmButton
            title={`Delete ${firstName}'s account?`}
            description={<p>Only possible for accounts without attendance history (for example, created by mistake). Otherwise disable the account instead.</p>}
            confirmLabel="Delete for good"
            destructive
            variant="ghost"
            onConfirm={async () => {
              const ok = await runAction(() => deletePerson(id));
              if (ok) router.replace("/admin/people");
              return ok;
            }}
          >
            Delete
          </ConfirmButton>
        </div>
      </div>
    </Panel>
  );
}
