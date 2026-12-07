"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { act, ActionError, bumpRoster, dbError, type ActionResult } from "@/lib/admin/action";
import { courseSettingsSchema, SETTING_FIELDS } from "@/lib/admin/settings-fields";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase } from "@/lib/supabase/server";
import { regNumber } from "../people/schema";

const courseSchema = z.object({
  code: z.string().trim().regex(/^\d{1,6}$/, "The course code is 1 to 6 digits (it is typed on the keypad), e.g. 101"),
  name: z.string().trim().min(2, "Enter the course name").max(80, "Course name is too long"),
  instructor_id: z.uuid().nullable().or(z.literal("").transform(() => null)),
  active: z.boolean(),
});

const touch = (id?: string) => {
  revalidatePath("/admin/courses");
  if (id) revalidatePath(`/admin/courses/${id}`);
  revalidatePath("/admin/timetable");
};

export async function createCourse(input: unknown): Promise<ActionResult<{ id: string }>> {
  return act("createCourse", async (actor) => {
    const v = courseSchema.parse(input);
    const db = await getServerSupabase();
    const { data, error } = await db.from("courses").insert(v).select("id").single();
    if (error) dbError(error, { code: `Course code ${v.code} is already used.` });
    await writeAudit({ actorId: actor.id, action: "course.create", entity: "course", entityId: data.id, after: v });
    touch();
    return { ok: true, data: { id: data.id }, message: `${v.code} ${v.name} created.` };
  });
}

export async function updateCourse(id: string, input: unknown): Promise<ActionResult> {
  return act("updateCourse", async (actor) => {
    z.uuid().parse(id);
    const v = courseSchema.parse(input);
    const db = await getServerSupabase();
    const { data: before } = await db.from("courses").select("code, name, instructor_id, active").eq("id", id).maybeSingle();
    if (!before) throw new ActionError("That course no longer exists.");
    const { error } = await db.from("courses").update(v).eq("id", id);
    if (error) dbError(error, { code: `Course code ${v.code} is already used.` });
    await writeAudit({ actorId: actor.id, action: "course.update", entity: "course", entityId: id, before, after: v });
    if (before.code !== v.code || before.instructor_id !== v.instructor_id || before.active !== v.active) await bumpRoster(null);
    touch(id);
    return { ok: true, message: "Saved." };
  });
}

export async function deleteCourse(id: string): Promise<ActionResult> {
  return act("deleteCourse", async (actor) => {
    z.uuid().parse(id);
    const db = await getServerSupabase();
    const { count } = await db.from("class_sessions").select("id", { count: "exact", head: true }).eq("course_id", id);
    if ((count ?? 0) > 0) throw new ActionError("This course has class sessions on record. Mark it inactive instead, so the history stays.");
    const { data: before } = await db.from("courses").select("code, name").eq("id", id).maybeSingle();
    const { error } = await db.from("courses").delete().eq("id", id);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "course.delete", entity: "course", entityId: id, before });
    await bumpRoster(null);
    touch();
    return { ok: true, message: "Course deleted." };
  });
}

// ---------------------------------------------------------------- enrollments

export async function enrollStudents(courseId: string, studentIds: string[]): Promise<ActionResult> {
  return act("enrollStudents", async (actor) => {
    z.uuid().parse(courseId);
    const ids = z.array(z.uuid()).min(1, "Choose at least one student").max(1000).parse(studentIds);
    const db = await getServerSupabase();
    const { error } = await db.from("enrollments").upsert(ids.map((student_id) => ({ course_id: courseId, student_id })), { onConflict: "course_id,student_id", ignoreDuplicates: true });
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "enrollment.add", entity: "course", entityId: courseId, after: { student_ids: ids } });
    await bumpRoster(null);
    touch(courseId);
    return { ok: true, message: `${ids.length} student${ids.length === 1 ? "" : "s"} enrolled.` };
  });
}

/** Paste a list of registration numbers (one per line, or separated by commas/spaces). */
export async function enrollByRegNumbers(courseId: string, text: string): Promise<ActionResult<{ unknown: string[] }>> {
  return act("enrollByRegNumbers", async (actor) => {
    z.uuid().parse(courseId);
    const tokens = [...new Set(text.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean))];
    if (tokens.length === 0) throw new ActionError("Paste at least one registration number.");
    if (tokens.length > 1000) throw new ActionError("Paste at most 1000 registration numbers at a time.");
    const regs = tokens.map((t) => regNumber.safeParse(t)).flatMap((r, i) => (r.success ? [r.data] : [tokens[i]]));
    const db = await getServerSupabase();
    const { data, error } = await db.from("students").select("profile_id, reg_number").in("reg_number", regs);
    if (error) throw new Error(error.message);
    const found = new Map((data ?? []).map((s) => [s.reg_number, s.profile_id]));
    const unknown = regs.filter((r) => !found.has(r));
    if (found.size === 0) throw new ActionError(`None of these registration numbers exist: ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? "…" : ""}`);
    const { error: e2 } = await db.from("enrollments").upsert([...found.values()].map((student_id) => ({ course_id: courseId, student_id })), { onConflict: "course_id,student_id", ignoreDuplicates: true });
    if (e2) dbError(e2);
    await writeAudit({ actorId: actor.id, action: "enrollment.add", entity: "course", entityId: courseId, after: { reg_numbers: [...found.keys()] } });
    await bumpRoster(null);
    touch(courseId);
    return {
      ok: true,
      data: { unknown },
      message: `${found.size} enrolled.${unknown.length ? ` Not found: ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ""}.` : ""}`,
    };
  });
}

export async function unenrollStudent(courseId: string, studentId: string): Promise<ActionResult> {
  return act("unenrollStudent", async (actor) => {
    z.uuid().parse(courseId);
    z.uuid().parse(studentId);
    const db = await getServerSupabase();
    const { error } = await db.from("enrollments").delete().eq("course_id", courseId).eq("student_id", studentId);
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "enrollment.remove", entity: "course", entityId: courseId, before: { student_id: studentId } });
    await bumpRoster(null);
    touch(courseId);
    return { ok: true, message: "Removed from the course. Their past attendance is kept." };
  });
}

// ---------------------------------------------------------------- per-course settings

export async function saveCourseSettings(courseId: string, input: unknown): Promise<ActionResult> {
  return act("saveCourseSettings", async (actor) => {
    z.uuid().parse(courseId);
    const v = courseSettingsSchema.parse(input) as Record<string, number | null>;
    const db = await getServerSupabase();
    const { data: global } = await db.from("settings").select("*").is("course_id", null).single();
    const eff = (k: string) => (v[k] ?? (global as Record<string, number>)[k]);
    if (eff("late_until_min") < eff("on_time_until_min")) throw new ActionError("\"Late until\" must be at or after \"On time until\" (counting the global values).");

    const allEmpty = SETTING_FIELDS.every((f) => v[f.key] === null);
    const { data: before } = await db.from("settings").select("*").eq("course_id", courseId).maybeSingle();
    const { error } = allEmpty
      ? await db.from("settings").delete().eq("course_id", courseId)
      : await db.from("settings").upsert({ course_id: courseId, ...v }, { onConflict: "course_id" });
    if (error) dbError(error);
    await writeAudit({ actorId: actor.id, action: "settings.course", entity: "course", entityId: courseId, before, after: allEmpty ? null : v });
    await bumpRoster(null); // devices cache the settings with the roster
    touch(courseId);
    return { ok: true, message: allEmpty ? "This course now uses the global settings." : "Course settings saved." };
  });
}
