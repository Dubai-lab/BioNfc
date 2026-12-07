import "server-only";
import nodemailer, { type Transporter } from "nodemailer";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { SITE_URL } from "@/lib/env";

let transporter: Transporter | undefined;

function getTransport(): Transporter {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS?.replace(/\s+/g, "");
  if (!user || !pass) throw new Error("SMTP_USER / SMTP_PASS are not set in web/.env.local");
  const port = Number(process.env.SMTP_PORT ?? 465);
  transporter ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? "smtp.gmail.com",
    port,
    secure: port === 465,
    auth: { user, pass },
  });
  return transporter;
}

const from = () => `"${process.env.SMTP_FROM_NAME ?? "BioFRID Attendance"}" <${process.env.SMTP_USER}>`;

/** Demo accounts use example domains and are never emailed. */
const isDeliverable = (to: string) => !/@([a-z0-9-]+\.)*(test|example|invalid|localhost)$/i.test(to);

/**
 * Queue an email in email_outbox and try to send it straight away.
 * If Gmail refuses (daily limit, network), it stays queued and flushOutbox() retries later.
 */
export async function queueEmail(msg: { to: string; subject: string; html: string; text: string }, opts: { sendNow?: boolean } = {}) {
  if (!isDeliverable(msg.to)) return { queued: false, sent: false };
  const admin = getAdminSupabase();
  const { data, error } = await admin
    .from("email_outbox")
    .insert({ to_email: msg.to, subject: msg.subject, html: msg.html, text_body: msg.text })
    .select("id")
    .single();
  if (error) throw new Error(`Could not queue email: ${error.message}`);
  if (opts.sendNow === false) return { queued: true, sent: false }; // bulk: flushOutbox() sends it
  const sent = await deliver(data.id, msg);
  return { queued: true, sent };
}

async function deliver(id: string, msg: { to: string; subject: string; html: string; text: string }) {
  const admin = getAdminSupabase();
  try {
    await getTransport().sendMail({ from: from(), to: msg.to, subject: msg.subject, html: msg.html, text: msg.text });
    await admin.from("email_outbox").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", id);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[mail] send failed:", message);
    const { data } = await admin.from("email_outbox").select("attempts").eq("id", id).single();
    const attempts = (data?.attempts ?? 0) + 1;
    await admin
      .from("email_outbox")
      .update({ attempts, last_error: message, status: attempts >= 5 ? "failed" : "pending" })
      .eq("id", id);
    return false;
  }
}

/** Retry queued emails (called by the scheduled job in phase 7). */
export async function flushOutbox(limit = 20) {
  const admin = getAdminSupabase();
  const { data, error } = await admin
    .from("email_outbox")
    .select("id, to_email, subject, html, text_body")
    .eq("status", "pending")
    .order("created_at")
    .limit(limit);
  if (error) throw new Error(error.message);
  let sent = 0;
  for (const m of data ?? []) {
    if (await deliver(m.id, { to: m.to_email, subject: m.subject, html: m.html, text: m.text_body })) sent++;
  }
  return { attempted: data?.length ?? 0, sent };
}

// ---------- templates ---------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function frame(title: string, body: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#1c1917">
  <p style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#57534e;margin:0 0 24px">BioFRID Attendance</p>
  <h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>${body}
  <p style="font-size:12px;color:#78716c;margin:28px 0 0">This message was sent by the attendance system. Replies are not read.</p>
</div>`;
}

/** Welcome email with the temporary password. The user must change it at first sign-in. */
export function welcomeEmail(p: { fullName: string; email: string; loginId: string; tempPassword: string; role: string }) {
  const first = p.fullName.split(" ")[0];
  const url = `${SITE_URL}/login`;
  const html = frame(
    `Welcome, ${first}`,
    `<p style="font-size:15px;line-height:1.6;margin:0 0 16px">An account was created for you as <strong>${esc(p.role)}</strong>. Sign in with:</p>
  <table style="font-size:14px;border-collapse:collapse;margin:0 0 20px">
    <tr><td style="padding:4px 16px 4px 0;color:#57534e">Login</td><td style="font-family:monospace">${esc(p.loginId)}</td></tr>
    <tr><td style="padding:4px 16px 4px 0;color:#57534e">Temporary password</td><td style="font-family:monospace">${esc(p.tempPassword)}</td></tr>
  </table>
  <p style="margin:0 0 20px"><a href="${url}" style="display:inline-block;background:#1c1917;color:#fff;text-decoration:none;padding:11px 18px;border-radius:6px;font-size:14px">Sign in</a></p>
  <p style="font-size:14px;line-height:1.6;margin:0">You'll be asked to choose your own password straight away. You can also sign in with ${esc(p.email)}.</p>`,
  );
  const text = `Welcome, ${first}\n\nAn account was created for you as ${p.role}.\nLogin: ${p.loginId}\nTemporary password: ${p.tempPassword}\n\nSign in at ${url} — you'll be asked to choose your own password straight away.`;
  return { subject: "Your BioFRID attendance account", html, text };
}

export function proxyAlertEmail(p: { instructorName: string; studentName: string; course: string; when: string; reason: string }) {
  const html = frame(
    "Suspected proxy attendance",
    `<p style="font-size:15px;line-height:1.6;margin:0 0 16px">Hello ${esc(p.instructorName.split(" ")[0])}, a fingerprint check failed in <strong>${esc(p.course)}</strong> at ${esc(p.when)}.</p>
  <p style="font-size:15px;line-height:1.6;margin:0 0 16px">Card owner: <strong>${esc(p.studentName)}</strong><br>Result: ${esc(p.reason)}</p>
  <p style="margin:0"><a href="${SITE_URL}/instructor" style="color:#1d4d3e">Review it on the website</a></p>`,
  );
  const text = `Suspected proxy in ${p.course} at ${p.when}. Card owner: ${p.studentName}. Result: ${p.reason}. Review: ${SITE_URL}/instructor`;
  return { subject: `Suspected proxy: ${p.studentName}, ${p.course}`, html, text };
}
