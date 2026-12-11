"use server";

import { randomInt } from "node:crypto";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { act, ActionError, bumpRoster, dbError, type ActionResult } from "@/lib/admin/action";
import { writeAudit } from "@/lib/audit";
import { cardUid } from "@/lib/device/schemas";
import { shortName } from "@/lib/attendance/lcd";
import { flushOutbox, queueEmail, welcomeEmail } from "@/lib/mail";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { getServerSupabase } from "@/lib/supabase/server";
import { personSchema, studentRowSchema, type PersonInput } from "./schema";

// ---------------------------------------------------------------- helpers

/** Readable temporary password, e.g. "Kmrtpa-4827". The user must change it at first sign-in. */
function makeTempPassword() {
  const pick = (chars: string, n: number) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join("");
  return `${pick("ABCDEFGHJKMNPQRSTUVWXYZ", 1)}${pick("abcdefghjkmnpqrstuvwxyz", 5)}-${pick("23456789", 4)}`;
}

const ROLE_LABEL = { admin: "administrator", instructor: "instructor", student: "student" } as const;

/** Next free staff number: STF/001, STF/002, ... (one more than the highest in use). */
async function nextStaffNumber() {
  const { data, error } = await getAdminSupabase().from("instructors").select("staff_number").like("staff_number", "STF/%");
  if (error) throw new Error(`staff numbers: ${error.message}`);
  const max = Math.max(0, ...(data ?? []).map((r) => Number(/^STF\/(\d+)$/.exec(r.staff_number)?.[1] ?? 0)));
  return `STF/${String(max + 1).padStart(3, "0")}`;
}

async function assertUnique(v: PersonInput, exceptId?: string) {
  const db = getAdminSupabase();
  const emailQ = db.from("profiles").select("id").eq("email", v.email);
  const [{ data: e }, other] = await Promise.all([
    exceptId ? emailQ.neq("id", exceptId) : emailQ,
    v.role === "student"
      ? (exceptId ? db.from("students").select("profile_id").eq("reg_number", v.reg_number).neq("profile_id", exceptId) : db.from("students").select("profile_id").eq("reg_number", v.reg_number))
      : Promise.resolve({ data: [] as unknown[] }),
  ]);
  if (e && e.length) throw new ActionError(`${v.email} is already used by another account.`);
  if (other.data && other.data.length && v.role === "student") throw new ActionError(`Registration number ${v.reg_number} is already used.`);
}

/** Inserts the student/instructor row and returns the sign-in ID (reg number, generated staff number, or email). */
async function insertRoleRow(v: PersonInput, id: string): Promise<string> {
  const db = getAdminSupabase();
  if (v.role === "student") {
    const { error } = await db.from("students").insert({ profile_id: id, reg_number: v.reg_number, programme: v.programme || null, year_of_study: v.year_of_study ?? null });
    if (error) dbError(error, { reg_number: `Registration number ${v.reg_number} is already used.` });
    return v.reg_number;
  }
  if (v.role === "instructor") {
    // two admins adding instructors at the same moment can pick the same number: retry
    for (let attempt = 0; attempt < 5; attempt++) {
      const staff = await nextStaffNumber();
      const { error } = await db.from("instructors").insert({ profile_id: id, staff_number: staff, department: v.department });
      if (!error) return staff;
      if (error.code !== "23505" || !`${error.message} ${error.details ?? ""}`.includes("staff_number")) dbError(error);
    }
    throw new Error("could not assign a free staff number");
  }
  return v.email;
}

/** Creates the auth user + profile + role row and queues the welcome email. Rolls back on failure. */
async function createAccount(v: PersonInput, actorId: string, opts: { sendNow: boolean }) {
  const admin = getAdminSupabase();
  await assertUnique(v);
  const tempPassword = makeTempPassword();
  const { data, error } = await admin.auth.admin.createUser({
    email: v.email,
    password: tempPassword,
    email_confirm: true,
    app_metadata: { role: v.role, must_change_password: true },
    user_metadata: { full_name: v.full_name },
  });
  if (error || !data.user) {
    if (error && /already|registered|exists/i.test(error.message)) throw new ActionError(`${v.email} is already used by another account.`);
    throw new Error(`create user: ${error?.message}`);
  }
  const id = data.user.id;
  let loginId: string;
  try {
    // the insert trigger may have run before app_metadata was written: set everything explicitly
    const { error: pErr } = await admin.from("profiles").update({ role: v.role, full_name: v.full_name, phone: v.phone || null, must_change_password: true }).eq("id", id);
    if (pErr) throw new Error(`profile: ${pErr.message}`);
    loginId = await insertRoleRow(v, id);
  } catch (err) {
    await admin.auth.admin.deleteUser(id);
    throw err;
  }

  let emailed = false;
  try {
    const mail = welcomeEmail({ fullName: v.full_name, email: v.email, loginId, tempPassword, role: ROLE_LABEL[v.role] });
    emailed = (await queueEmail({ to: v.email, ...mail }, { sendNow: opts.sendNow })).sent;
  } catch (err) {
    console.error("[createAccount] welcome email", err);
  }
  await writeAudit({ actorId, action: "person.create", entity: "profile", entityId: id, after: { role: v.role, full_name: v.full_name, email: v.email, login: loginId } });
  return { id, tempPassword, emailed, loginId };
}

// ---------------------------------------------------------------- people

export async function createPerson(input: unknown): Promise<ActionResult<{ id: string; tempPassword: string; emailed: boolean; loginId: string }>> {
  return act("createPerson", async (actor) => {
    const v = personSchema.parse(input);
    const r = await createAccount(v, actor.id, { sendNow: true });
    revalidatePath("/admin/people");
    return {
      ok: true,
      data: r,
      message: r.emailed ? `Account created. Welcome email sent to ${v.email}.` : "Account created. The welcome email is queued; give the temporary password in person if it doesn't arrive.",
    };
  });
}

export async function updatePerson(id: string, input: unknown): Promise<ActionResult> {
  return act("updatePerson", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const { data: before, error } = await db.from("profiles").select("id, role, full_name, email, phone, students(reg_number, programme, year_of_study), instructors(staff_number, department)").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!before) throw new ActionError("That person no longer exists.");
    const v = personSchema.parse({ ...(input as object), role: before.role });
    await assertUnique(v, id);

    const admin = getAdminSupabase();
    // name and email go through the auth record (the sync trigger copies them to the profile)
    if (v.email !== before.email || v.full_name !== before.full_name) {
      const { error: aErr } = await admin.auth.admin.updateUserById(id, { email: v.email, email_confirm: true, user_metadata: { full_name: v.full_name } });
      if (aErr) {
        if (/already|registered|exists/i.test(aErr.message)) throw new ActionError(`${v.email} is already used by another account.`);
        throw new Error(aErr.message);
      }
    }
    const { error: pErr } = await db.from("profiles").update({ full_name: v.full_name, phone: v.phone || null }).eq("id", id);
    if (pErr) dbError(pErr);
    if (v.role === "student") {
      const { error: sErr } = await db.from("students").update({ reg_number: v.reg_number, programme: v.programme || null, year_of_study: v.year_of_study ?? null }).eq("profile_id", id);
      if (sErr) dbError(sErr, { reg_number: `Registration number ${v.reg_number} is already used.` });
    } else if (v.role === "instructor") {
      const { error: iErr } = await db.from("instructors").update({ department: v.department }).eq("profile_id", id); // staff number never changes
      if (iErr) dbError(iErr);
    }
    await writeAudit({ actorId: actor.id, action: "person.update", entity: "profile", entityId: id, before, after: v });
    if (v.full_name !== before.full_name) await bumpRoster(null); // the name is shown on the LCD
    revalidatePath("/admin/people");
    revalidatePath(`/admin/people/${id}`);
    return { ok: true, message: "Saved." };
  });
}

export async function setPersonActive(id: string, active: boolean): Promise<ActionResult> {
  return act("setPersonActive", async (actor) => {
    z.uuid().parse(id);
    if (id === actor.id) throw new ActionError("You can't disable your own account.");
    const db = await getServerSupabase();
    const { error } = await db.from("profiles").update({ active }).eq("id", id);
    if (error) dbError(error);
    // A ban also ends the person's current sessions (their refresh token stops working).
    const { error: bErr } = await getAdminSupabase().auth.admin.updateUserById(id, { ban_duration: active ? "none" : "876000h" });
    if (bErr) throw new Error(`ban: ${bErr.message}`);
    await writeAudit({ actorId: actor.id, action: active ? "person.enable" : "person.disable", entity: "profile", entityId: id });
    await bumpRoster(null);
    revalidatePath("/admin/people");
    revalidatePath(`/admin/people/${id}`);
    return { ok: true, message: active ? "Account enabled." : "Account disabled. The person can no longer sign in or use their card." };
  });
}

export async function issueTempPassword(id: string): Promise<ActionResult<{ tempPassword: string; emailed: boolean }>> {
  return act("issueTempPassword", async (actor) => {
    z.uuid().parse(id);
    if (id === actor.id) throw new ActionError("Change your own password from the account menu.");
    const admin = getAdminSupabase();
    const { data: p, error } = await admin.from("profiles").select("role, full_name, email, students(reg_number), instructors(staff_number)").eq("id", id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!p) throw new ActionError("That person no longer exists.");
    const tempPassword = makeTempPassword();
    const { error: aErr } = await admin.auth.admin.updateUserById(id, { password: tempPassword, app_metadata: { role: p.role, must_change_password: true } });
    if (aErr) throw new Error(aErr.message);
    await admin.from("profiles").update({ must_change_password: true }).eq("id", id);
    const st = p.students as unknown as { reg_number: string } | null;
    const ins = p.instructors as unknown as { staff_number: string } | null;
    const loginId = st?.reg_number ?? ins?.staff_number ?? p.email;
    let emailed = false;
    try {
      const mail = welcomeEmail({ fullName: p.full_name, email: p.email, loginId, tempPassword, role: ROLE_LABEL[p.role as keyof typeof ROLE_LABEL] });
      emailed = (await queueEmail({ to: p.email, ...mail, subject: "Your new temporary password" })).sent;
    } catch (err) {
      console.error("[issueTempPassword] email", err);
    }
    await writeAudit({ actorId: actor.id, action: "person.temp_password", entity: "profile", entityId: id });
    revalidatePath(`/admin/people/${id}`);
    return { ok: true, data: { tempPassword, emailed }, message: emailed ? `New temporary password emailed to ${p.email}.` : "New temporary password set (email queued)." };
  });
}

export async function deletePerson(id: string): Promise<ActionResult> {
  return act("deletePerson", async (actor) => {
    z.uuid().parse(id);
    if (id === actor.id) throw new ActionError("You can't delete your own account.");
    const db = await getServerSupabase();
    const [att, opened, teaches] = await Promise.all([
      db.from("attendance_records").select("id", { count: "exact", head: true }).eq("student_id", id),
      db.from("class_sessions").select("id", { count: "exact", head: true }).eq("opened_by", id),
      db.from("courses").select("id", { count: "exact", head: true }).eq("instructor_id", id),
    ]);
    if ((att.count ?? 0) > 0 || (opened.count ?? 0) > 0) throw new ActionError("This person has attendance history. Disable the account instead, so the records stay complete.");
    if ((teaches.count ?? 0) > 0) throw new ActionError("This instructor still teaches courses. Give the courses to someone else first.");
    const { data: before } = await db.from("profiles").select("role, full_name, email").eq("id", id).maybeSingle();
    const { error } = await getAdminSupabase().auth.admin.deleteUser(id);
    if (error) throw new Error(error.message);
    await writeAudit({ actorId: actor.id, action: "person.delete", entity: "profile", entityId: id, before });
    await bumpRoster(null);
    revalidatePath("/admin/people");
    return { ok: true, message: "Account deleted." };
  });
}

// ---------------------------------------------------------------- CSV import (students)

export type ImportRow = z.infer<typeof studentRowSchema> & { line: number };
export type PreviewRow = { line: number; values: Record<string, string>; row?: ImportRow; errors: string[] };

/** Checks every row (format, duplicates in the file and in the database) without changing anything. */
export async function previewStudentImport(rows: { line: number; values: Record<string, string> }[]): Promise<ActionResult<PreviewRow[]>> {
  return act("previewStudentImport", async () => {
    if (rows.length === 0) throw new ActionError("The file has no rows.");
    if (rows.length > 500) throw new ActionError("Import at most 500 students at a time.");
    const db = getAdminSupabase();
    const out: PreviewRow[] = rows.map(({ line, values }) => {
      const r = studentRowSchema.safeParse(values);
      return r.success ? { line, values, row: { ...r.data, line }, errors: [] } : { line, values, errors: r.error.issues.map((i) => `${i.path.join(".") || "row"}: ${i.message}`) };
    });
    const regs = out.flatMap((r) => (r.row ? [r.row.reg_number] : []));
    const emails = out.flatMap((r) => (r.row ? [r.row.email] : []));
    const [{ data: takenRegs }, { data: takenEmails }] = await Promise.all([
      regs.length ? db.from("students").select("reg_number").in("reg_number", regs) : Promise.resolve({ data: [] as { reg_number: string }[] }),
      emails.length ? db.from("profiles").select("email").in("email", emails) : Promise.resolve({ data: [] as { email: string }[] }),
    ]);
    const regSet = new Set((takenRegs ?? []).map((r) => r.reg_number));
    const emailSet = new Set((takenEmails ?? []).map((r) => r.email));
    const seenReg = new Map<string, number>();
    const seenEmail = new Map<string, number>();
    for (const r of out) {
      if (!r.row) continue;
      if (regSet.has(r.row.reg_number)) r.errors.push(`${r.row.reg_number} already exists`);
      if (emailSet.has(r.row.email)) r.errors.push(`${r.row.email} already has an account`);
      if (seenReg.has(r.row.reg_number)) r.errors.push(`same registration number as line ${seenReg.get(r.row.reg_number)}`);
      if (seenEmail.has(r.row.email)) r.errors.push(`same email as line ${seenEmail.get(r.row.email)}`);
      seenReg.set(r.row.reg_number, r.line);
      seenEmail.set(r.row.email, r.line);
    }
    return { ok: true, data: out };
  });
}

export type ImportResult = { line: number; reg_number: string; full_name: string; status: "created" | "failed"; error?: string };

/** Creates the valid rows one by one (an error on one row does not stop the others). */
export async function importStudents(rows: ImportRow[], courseId: string | null): Promise<ActionResult<ImportResult[]>> {
  return act("importStudents", async (actor) => {
    if (rows.length > 500) throw new ActionError("Import at most 500 students at a time.");
    const db = getAdminSupabase();
    if (courseId) {
      z.uuid().parse(courseId);
      const { data: c } = await db.from("courses").select("id").eq("id", courseId).maybeSingle();
      if (!c) throw new ActionError("That course no longer exists.");
    }
    const results: ImportResult[] = [];
    const created: string[] = [];
    for (const raw of rows) {
      const v = studentRowSchema.safeParse(raw);
      if (!v.success) {
        results.push({ line: raw.line, reg_number: String(raw.reg_number ?? ""), full_name: String(raw.full_name ?? ""), status: "failed", error: v.error.issues[0]?.message });
        continue;
      }
      try {
        const { id } = await createAccount({ role: "student", ...v.data }, actor.id, { sendNow: false });
        created.push(id);
        results.push({ line: raw.line, reg_number: v.data.reg_number, full_name: v.data.full_name, status: "created" });
      } catch (err) {
        results.push({ line: raw.line, reg_number: v.data.reg_number, full_name: v.data.full_name, status: "failed", error: err instanceof ActionError ? err.message : "server error" });
        if (!(err instanceof ActionError)) console.error("[importStudents]", err);
      }
    }
    if (courseId && created.length) {
      const { error } = await db.from("enrollments").upsert(created.map((student_id) => ({ course_id: courseId, student_id })), { onConflict: "course_id,student_id", ignoreDuplicates: true });
      if (error) console.error("[importStudents] enroll", error.message);
      await bumpRoster(null);
    }
    await writeAudit({ actorId: actor.id, action: "person.import", entity: "profile", after: { created: created.length, failed: results.length - created.length, course_id: courseId } });
    // welcome emails go out after the response (Gmail is slow; the outbox keeps any that fail)
    if (created.length) after(() => flushOutbox(created.length).catch((e) => console.error("[importStudents] flush", e)));
    revalidatePath("/admin/people");
    return { ok: true, data: results, message: `${created.length} of ${rows.length} students created.` };
  });
}

// ---------------------------------------------------------------- cards and fingerprints

async function personName(id: string) {
  const { data, error } = await getAdminSupabase().from("profiles").select("full_name, active").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new ActionError("That person no longer exists.");
  return data;
}

async function activeDevice(deviceId: string) {
  const { data, error } = await getAdminSupabase().from("devices").select("id, name, active, fp_capacity").eq("id", deviceId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new ActionError("That device no longer exists.");
  if (!data.active) throw new ActionError(`${data.name} is disabled.`);
  return data;
}

/** Types a card UID in by hand (no device needed). */
export async function assignCardUid(profileId: string, uidInput: string): Promise<ActionResult> {
  return act("assignCardUid", async (actor) => {
    z.uuid().parse(profileId);
    const parsed = cardUid.safeParse(uidInput);
    if (!parsed.success) throw new ActionError("A card UID is 8 to 20 hex characters, e.g. A1B2C3D4.");
    const uid = parsed.data;
    await personName(profileId);
    const db = await getServerSupabase();
    const { data: existing, error } = await db.from("cards").select("id, profile_id, profiles(full_name)").eq("uid", uid).maybeSingle();
    if (error) throw new Error(error.message);
    if (existing && existing.profile_id !== profileId) {
      const owner = (existing.profiles as unknown as { full_name: string } | null)?.full_name ?? "someone else";
      throw new ActionError(`Card ${uid} already belongs to ${owner}.`);
    }
    const { error: offErr } = await db.from("cards").update({ active: false }).eq("profile_id", profileId).eq("active", true).neq("uid", uid);
    if (offErr) dbError(offErr);
    const { error: onErr } = existing
      ? await db.from("cards").update({ active: true, assigned_at: new Date().toISOString() }).eq("id", existing.id)
      : await db.from("cards").insert({ uid, profile_id: profileId });
    if (onErr) dbError(onErr, { uid: `Card ${uid} is already registered.` });
    await writeAudit({ actorId: actor.id, action: "card.assign", entity: "card", entityId: uid, after: { profile_id: profileId, via: "typed" } });
    await bumpRoster(null);
    revalidatePath(`/admin/people/${profileId}`);
    revalidatePath("/admin/people");
    return { ok: true, message: `Card ${uid} assigned.` };
  });
}

export async function removeCard(profileId: string): Promise<ActionResult> {
  return act("removeCard", async (actor) => {
    z.uuid().parse(profileId);
    const db = await getServerSupabase();
    const { data, error } = await db.from("cards").update({ active: false }).eq("profile_id", profileId).eq("active", true).select("uid");
    if (error) dbError(error);
    if (!data?.length) throw new ActionError("This person has no active card.");
    await writeAudit({ actorId: actor.id, action: "card.remove", entity: "card", entityId: data[0].uid, before: { profile_id: profileId } });
    await bumpRoster(null);
    revalidatePath(`/admin/people/${profileId}`);
    return { ok: true, message: `Card ${data[0].uid} removed. It no longer works on any device.` };
  });
}

async function queueCommand(actorId: string, deviceId: string, type: "READ_CARD" | "ENROLL" | "DELETE_FINGERPRINT", profileId: string, payload: Record<string, unknown>) {
  const db = await getServerSupabase();
  const { data, error } = await db
    .from("device_commands")
    .insert({ device_id: deviceId, type, payload, target_profile_id: profileId, created_by: actorId })
    .select("id")
    .single();
  if (error) dbError(error);
  await writeAudit({ actorId, action: `command.${type.toLowerCase()}`, entity: "device_command", entityId: data.id, after: { device_id: deviceId, ...payload } });
  return data.id as string;
}

/** The device reports the next card tapped on it, which becomes this person's card. */
export async function requestCardRead(profileId: string, deviceId: string): Promise<ActionResult<{ commandId: string }>> {
  return act("requestCardRead", async (actor) => {
    z.uuid().parse(profileId);
    z.uuid().parse(deviceId);
    const p = await personName(profileId);
    const d = await activeDevice(deviceId);
    const commandId = await queueCommand(actor.id, deviceId, "READ_CARD", profileId, { profile_id: profileId, display_name: shortName(p.full_name) });
    revalidatePath(`/admin/people/${profileId}`);
    return { ok: true, data: { commandId }, message: `Sent to ${d.name}. Tap the new card on it.` };
  });
}

/** Picks a free sensor slot (or the person's existing one on that device) and sends ENROLL. */
export async function requestEnroll(profileId: string, deviceId: string): Promise<ActionResult<{ commandId: string; slot: number }>> {
  return act("requestEnroll", async (actor) => {
    z.uuid().parse(profileId);
    z.uuid().parse(deviceId);
    const p = await personName(profileId);
    if (!p.active) throw new ActionError("Enable the account before enrolling a fingerprint.");
    const d = await activeDevice(deviceId);
    const db = getAdminSupabase();
    const [{ data: prints, error: e1 }, { data: open, error: e2 }] = await Promise.all([
      db.from("fingerprints").select("slot, profile_id").eq("device_id", deviceId),
      db.from("device_commands").select("payload, target_profile_id").eq("device_id", deviceId).eq("type", "ENROLL").in("status", ["pending", "sent", "in_progress"]),
    ]);
    if (e1 || e2) throw new Error((e1 ?? e2)!.message);
    if ((open ?? []).some((c) => c.target_profile_id === profileId)) throw new ActionError(`An enrolment for this person is already waiting on ${d.name}.`);
    const own = prints?.find((f) => f.profile_id === profileId)?.slot;
    let slot = own;
    if (!slot) {
      const used = new Set<number>([...(prints ?? []).map((f) => f.slot), ...(open ?? []).map((c) => Number((c.payload as { slot?: number })?.slot))]);
      for (let s = 1; s <= d.fp_capacity; s++) if (!used.has(s)) { slot = s; break; }
    }
    if (!slot) throw new ActionError(`The sensor on ${d.name} is full (${d.fp_capacity} fingerprints). Delete unused ones first.`);
    const commandId = await queueCommand(actor.id, deviceId, "ENROLL", profileId, { slot, profile_id: profileId, display_name: shortName(p.full_name) });
    revalidatePath(`/admin/people/${profileId}`);
    return { ok: true, data: { commandId, slot }, message: `Sent to ${d.name} (slot ${slot}). Ask ${p.full_name.split(" ")[0]} to place a finger.` };
  });
}

export async function requestDeleteFingerprint(profileId: string, deviceId: string): Promise<ActionResult> {
  return act("requestDeleteFingerprint", async (actor) => {
    z.uuid().parse(profileId);
    z.uuid().parse(deviceId);
    const p = await personName(profileId);
    const d = await activeDevice(deviceId);
    const { data: fp } = await getAdminSupabase().from("fingerprints").select("slot").eq("device_id", deviceId).eq("profile_id", profileId).maybeSingle();
    if (!fp) throw new ActionError(`No fingerprint for this person on ${d.name}.`);
    await queueCommand(actor.id, deviceId, "DELETE_FINGERPRINT", profileId, { slot: fp.slot, profile_id: profileId, display_name: shortName(p.full_name) });
    revalidatePath(`/admin/people/${profileId}`);
    return { ok: true, message: `Delete sent to ${d.name}. The fingerprint stops working once the device confirms.` };
  });
}

export async function cancelCommand(commandId: string): Promise<ActionResult> {
  return act("cancelCommand", async (actor) => {
    z.uuid().parse(commandId);
    const db = await getServerSupabase();
    const { data, error } = await db
      .from("device_commands")
      .update({ status: "cancelled", completed_at: new Date().toISOString(), error: "Cancelled on the website" })
      .eq("id", commandId)
      .in("status", ["pending", "sent", "in_progress"])
      .select("target_profile_id");
    if (error) dbError(error);
    if (!data?.length) throw new ActionError("That command has already finished.");
    await writeAudit({ actorId: actor.id, action: "command.cancel", entity: "device_command", entityId: commandId });
    if (data[0].target_profile_id) revalidatePath(`/admin/people/${data[0].target_profile_id}`);
    return { ok: true, message: "Cancelled." };
  });
}
