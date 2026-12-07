"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getServerSupabase } from "@/lib/supabase/server";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { SITE_URL } from "@/lib/env";
import { ROLE_HOME, type Role } from "@/lib/types";

export interface FormState {
  error?: string;
  message?: string;
}

/** A reg number (2022/BSE/001), staff number or email → the account's email, or null. */
async function resolveLoginEmail(identifier: string): Promise<string | null> {
  const id = identifier.trim();
  if (id.includes("@")) return id.toLowerCase();

  const admin = getAdminSupabase();
  const upper = id.toUpperCase();

  const { data: student, error: sErr } = await admin
    .from("students")
    .select("profiles!inner(email, active)")
    .eq("reg_number", upper)
    .maybeSingle();
  if (sErr) throw new Error(sErr.message);
  const sp = student?.profiles as unknown as { email: string; active: boolean } | undefined;
  if (sp?.active) return sp.email;

  const { data: staff, error: iErr } = await admin
    .from("instructors")
    .select("profiles!inner(email, active)")
    .eq("staff_number", upper)
    .maybeSingle();
  if (iErr) throw new Error(iErr.message);
  const ip = staff?.profiles as unknown as { email: string; active: boolean } | undefined;
  return ip?.active ? ip.email : null;
}

/** Only allow redirects to our own pages. */
function safeNext(next: FormDataEntryValue | null): string | null {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : null;
}

const loginSchema = z.object({
  identifier: z.string().trim().min(3, "Enter your email or registration number"),
  password: z.string().min(1, "Enter your password"),
});

export async function signIn(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse({
    identifier: formData.get("identifier"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };

  let destination: string;
  try {
    const email = await resolveLoginEmail(parsed.data.identifier);
    // Same message for "no such user" and "wrong password" so accounts can't be guessed.
    if (!email) return { error: "That login and password don't match an account." };

    const supabase = await getServerSupabase();
    const { data, error } = await supabase.auth.signInWithPassword({ email, password: parsed.data.password });
    if (error || !data.user) {
      if (error?.status === 429) return { error: "Too many attempts. Wait a minute and try again." };
      return { error: "That login and password don't match an account." };
    }

    const { data: profile, error: pErr } = await supabase
      .from("profiles")
      .select("role, active, must_change_password")
      .eq("id", data.user.id)
      .single();
    if (pErr || !profile) {
      await supabase.auth.signOut();
      return { error: "Your account has no profile yet. Contact the administrator." };
    }
    if (!profile.active) {
      await supabase.auth.signOut();
      return { error: "This account is disabled. Contact the administrator." };
    }

    await writeAudit({ actorId: data.user.id, action: "auth.sign_in", entity: "profile", entityId: data.user.id });

    destination = profile.must_change_password
      ? "/account/password?first=1"
      : (safeNext(formData.get("next")) ?? ROLE_HOME[profile.role as Role]);
  } catch (err) {
    console.error("[signIn]", err);
    return { error: "We couldn't reach the server. Check your connection and try again." };
  }
  redirect(destination);
}

export async function requestPasswordReset(_prev: FormState, formData: FormData): Promise<FormState> {
  const identifier = String(formData.get("identifier") ?? "").trim();
  if (identifier.length < 3) return { error: "Enter your email or registration number" };

  try {
    const email = await resolveLoginEmail(identifier);
    if (email) {
      const supabase = await getServerSupabase();
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${SITE_URL}/auth/confirm?next=/account/password`,
      });
      if (error?.status === 429) return { error: "A reset email was sent recently. Wait a minute and try again." };
      if (error) console.error("[reset]", error.message);
    }
  } catch (err) {
    console.error("[requestPasswordReset]", err);
    return { error: "We couldn't reach the server. Try again in a moment." };
  }
  return {
    message: "If that account exists, a reset link is on its way to the email on file. It expires in one hour.",
  };
}

const passwordSchema = z
  .object({
    password: z
      .string()
      .min(8, "Use at least 8 characters")
      .regex(/[A-Za-z]/, "Include at least one letter")
      .regex(/[0-9]/, "Include at least one number"),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match", path: ["confirm"] });

export async function changePassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = passwordSchema.safeParse({ password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };

  let destination: string;
  try {
    const supabase = await getServerSupabase();
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) return { error: "Your session expired. Sign in again." };

    const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
    if (error) {
      if (error.code === "same_password") return { error: "Choose a password different from the current one." };
      return { error: error.message };
    }

    const admin = getAdminSupabase();
    const { data: profile, error: upErr } = await admin
      .from("profiles")
      .update({ must_change_password: false })
      .eq("id", auth.user.id)
      .select("role")
      .single();
    if (upErr || !profile) return { error: "Password changed, but we couldn't update your profile. Try signing in again." };
    // Keep the auth record in step: the profile sync trigger copies this flag on every later auth update.
    const { error: metaErr } = await admin.auth.admin.updateUserById(auth.user.id, {
      app_metadata: { role: profile.role, must_change_password: false },
    });
    if (metaErr) console.error("[changePassword] app_metadata", metaErr.message);

    await writeAudit({ actorId: auth.user.id, action: "auth.password_changed", entity: "profile", entityId: auth.user.id });
    destination = `${ROLE_HOME[profile.role as Role]}?password=changed`;
  } catch (err) {
    console.error("[changePassword]", err);
    return { error: "We couldn't reach the server. Try again in a moment." };
  }
  redirect(destination);
}

export async function signOut() {
  const supabase = await getServerSupabase();
  await supabase.auth.signOut();
  redirect("/login");
}
