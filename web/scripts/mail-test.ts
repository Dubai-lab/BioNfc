/** Sends one test email to SMTP_USER to prove the Gmail app password works.  npm run mail:test */
import { config } from "dotenv";
import nodemailer from "nodemailer";

config({ path: ".env.local", quiet: true });

async function main() {
  const user = process.env.SMTP_USER!;
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT ?? 465),
    secure: Number(process.env.SMTP_PORT ?? 465) === 465,
    auth: { user, pass: process.env.SMTP_PASS!.replace(/\s+/g, "") },
  });
  await t.verify();
  const info = await t.sendMail({
    from: `"${process.env.SMTP_FROM_NAME ?? "BioFRID Attendance"}" <${user}>`,
    to: user,
    subject: "BioFRID: email is working",
    text: "If you can read this, the attendance system can send email through your Gmail account.",
  });
  console.log("SMTP OK, message id", info.messageId);
}

main().catch((e: unknown) => {
  console.error("SMTP test failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
