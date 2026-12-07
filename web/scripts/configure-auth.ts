/**
 * Configures Supabase Auth for this project:
 *  - no public sign-up (accounts are created by the admin)
 *  - custom SMTP (Gmail app password from .env.local)
 *  - site URL + redirect allow-list
 *  - password-reset email that matches the site
 *
 *   npm run auth:configure
 */
import { managementFetch } from "./lib/management-api";

const env = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined) throw new Error(`Missing ${k} in web/.env.local`);
  return v;
};

const site = env("NEXT_PUBLIC_SITE_URL", "http://localhost:3000").replace(/\/$/, "");
const extraUrls = (process.env.AUTH_EXTRA_REDIRECT_URLS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const recoveryHtml = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#1c1917">
  <p style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#57534e;margin:0 0 24px">BioFRID Attendance</p>
  <h1 style="font-size:20px;margin:0 0 12px">Reset your password</h1>
  <p style="font-size:15px;line-height:1.6;margin:0 0 20px">
    Someone (hopefully you) asked to reset the password for <strong>{{ .Email }}</strong>.
    The link below works once and expires in one hour.
  </p>
  <p style="margin:0 0 24px">
    <a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/account/password"
       style="display:inline-block;background:#1c1917;color:#fff;text-decoration:none;padding:11px 18px;border-radius:6px;font-size:14px">
      Choose a new password
    </a>
  </p>
  <p style="font-size:13px;color:#57534e;line-height:1.6;margin:0">
    If you did not ask for this, ignore this email — your password stays the same.
  </p>
</div>`;

async function main() {
  const body = {
    site_url: site,
    uri_allow_list: [`${site}/**`, ...extraUrls].join(","),
    disable_signup: true,
    external_email_enabled: true,
    mailer_autoconfirm: false,
    password_min_length: 8,

    smtp_admin_email: env("SMTP_USER"),
    smtp_host: env("SMTP_HOST", "smtp.gmail.com"),
    smtp_port: env("SMTP_PORT", "465"),
    smtp_user: env("SMTP_USER"),
    smtp_pass: env("SMTP_PASS").replace(/\s+/g, ""),
    smtp_sender_name: env("SMTP_FROM_NAME", "BioFRID Attendance"),
    smtp_max_frequency: 30,
    rate_limit_email_sent: 100,

    mailer_subjects_recovery: "Reset your BioFRID password",
    mailer_templates_recovery_content: recoveryHtml,
  };

  await managementFetch("/config/auth", { method: "PATCH", body: JSON.stringify(body) });
  console.log(`Auth configured: sign-up disabled, SMTP ${body.smtp_host} as ${body.smtp_user}, site ${site}`);
}

main().catch((err: unknown) => {
  console.error("Auth configuration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
