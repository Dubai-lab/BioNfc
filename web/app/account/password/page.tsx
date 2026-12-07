import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { requireSignedIn } from "@/lib/auth";
import { signOut } from "@/app/(auth)/actions";
import { PasswordForm } from "./password-form";

export const metadata: Metadata = { title: "Choose a password" };

export default async function PasswordPage() {
  const profile = await requireSignedIn();
  const first = profile.must_change_password;

  return (
    <AuthShell
      title={first ? "Choose your own password" : "Change your password"}
      intro={
        first
          ? `Welcome, ${profile.full_name.split(" ")[0]}. You signed in with a temporary password, so pick a new one before continuing.`
          : `Signed in as ${profile.email}.`
      }
    >
      <PasswordForm />
      <form action={signOut} className="mt-6">
        <button type="submit" className="text-sm text-muted-foreground hover:text-foreground">
          Not you? Sign out
        </button>
      </form>
    </AuthShell>
  );
}
