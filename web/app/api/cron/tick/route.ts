import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runScheduledJobs } from "@/lib/jobs/scheduled";

export const dynamic = "force-dynamic";

/**
 * GET /api/cron/tick with "Authorization: Bearer <CRON_SECRET>": runs the scheduled jobs now.
 * Call it every minute from any scheduler (Vercel Cron, cron-job.org, a server crontab, `npm run jobs`).
 * Device heartbeats also run the jobs, so with a reader online this is a backup.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return NextResponse.json({ error: "CRON_SECRET is not configured", code: "not_configured" }, { status: 503 });
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) {
    return NextResponse.json({ error: "Unauthorized", code: "unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await runScheduledJobs());
  } catch (err) {
    console.error("[cron]", err);
    return NextResponse.json({ error: "Jobs failed; see the server log", code: "jobs_failed" }, { status: 500 });
  }
}
