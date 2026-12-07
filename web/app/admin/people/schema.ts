import { z } from "zod";

/** Shared by the forms (instant feedback) and the server actions (the real check). */
const name = z.string().trim().min(2, "Enter the full name").max(120, "Name is too long");
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address"));
const phone = z.string().trim().max(30, "Phone number is too long").regex(/^[+\d\s()-]*$/, "Phone: digits, spaces and + only").optional().or(z.literal(""));
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));

export const regNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9/-]{2,29}$/, "Registration number: letters, digits, / and - (e.g. 2022/BSE/001)");
export const staffNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9/-]{1,29}$/, "Staff number: letters, digits, / and - (e.g. STF/014)");
const year = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? undefined : Number(v)),
  z.number({ error: "Year must be a number" }).int().min(1, "Year 1 to 8").max(8, "Year 1 to 8").optional(),
);

export const personSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("student"), full_name: name, email, phone, reg_number: regNumber, programme: optionalText(80), year_of_study: year }),
  z.object({ role: z.literal("instructor"), full_name: name, email, phone, staff_number: staffNumber, department: optionalText(80) }),
  z.object({ role: z.literal("admin"), full_name: name, email, phone }),
]);
export type PersonInput = z.infer<typeof personSchema>;

/** One CSV row: reg_number, full_name, email, programme, year, phone (header names are case-insensitive). */
export const studentRowSchema = z.object({
  reg_number: regNumber,
  full_name: name,
  email,
  programme: optionalText(80),
  year_of_study: year,
  phone,
});

/** Form values (all strings, as typed). Lives here, not in the client form, so server pages can call emptyPerson(). */
export type Role = "student" | "instructor" | "admin";
export type PersonValues = {
  role: Role;
  full_name: string;
  email: string;
  phone: string;
  reg_number: string;
  programme: string;
  year_of_study: string;
  staff_number: string;
  department: string;
};

export const emptyPerson = (role: Role): PersonValues => ({
  role, full_name: "", email: "", phone: "", reg_number: "", programme: "", year_of_study: "", staff_number: "", department: "",
});
