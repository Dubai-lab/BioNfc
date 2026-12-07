"use client";

import { useActionState } from "react";
import Link from "next/link";
import { AuthShell } from "@/components/auth-shell";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormMessage, SubmitButton } from "@/components/form-bits";
import { requestPasswordReset, type FormState } from "../actions";

export default function ForgotPasswordPage() {
  const [state, action] = useActionState<FormState, FormData>(requestPasswordReset, {});
  return (
    <AuthShell
      title="Reset your password"
      intro="We'll email a one-time link to the address on your account."
    >
      <form action={action} className="grid gap-5">
        <FormMessage error={state.error} message={state.message} />
        {!state.message && (
          <>
            <div className="grid gap-2">
              <Label htmlFor="identifier">Email or registration number</Label>
              <Input id="identifier" name="identifier" autoComplete="username" required autoFocus className="h-10" />
            </div>
            <SubmitButton pendingText="Sending…">Send reset link</SubmitButton>
          </>
        )}
        <Link href="/login" className="text-sm text-muted-foreground hover:text-foreground">
          &larr; Back to sign in
        </Link>
      </form>
    </AuthShell>
  );
}
