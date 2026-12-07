import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth-shell";
import { getCurrentProfile } from "@/lib/auth";
import { ROLE_HOME } from "@/lib/types";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

const NOTICES: Record<string, string> = {
  link: "That link has expired or was already used. Ask for a new one below.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const profile = await getCurrentProfile().catch(() => null);
  if (profile?.active) redirect(profile.must_change_password ? "/account/password?first=1" : ROLE_HOME[profile.role]);

  const next = typeof sp.next === "string" ? sp.next : undefined;
  const notice = typeof sp.error === "string" ? NOTICES[sp.error] : undefined;

  return (
    <AuthShell
      title="Sign in"
      intro="Students can use their registration number. Staff can use their staff number or email."
      aside={
        <blockquote className="max-w-sm">
          <p className="font-serif text-2xl leading-snug">
            &ldquo;Tap in, tap out. Now and then, the reader asks for a finger too.&rdquo;
          </p>
          <p className="mt-4 text-sm text-muted-foreground">
            No account yet? Accounts are created by the administrator, and the login details arrive by email.
          </p>
        </blockquote>
      }
    >
      <LoginForm next={next} notice={notice} />
    </AuthShell>
  );
}
