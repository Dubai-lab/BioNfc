/**
 * Runs the scheduled jobs every minute by calling /api/cron/tick (for local use or a small server).
 *   npm run jobs                 loop every 60 s
 *   npm run jobs -- --once       one run, prints the report
 * Needs CRON_SECRET in .env.local; APP_URL defaults to http://localhost:3000.
 */
process.loadEnvFile(".env.local");

const url = `${process.env.APP_URL ?? "http://localhost:3000"}/api/cron/tick`;
const secret = process.env.CRON_SECRET;
if (!secret) {
  console.error("CRON_SECRET is missing from .env.local");
  process.exit(1);
}

async function tick() {
  try {
    const r = await fetch(url, { headers: { authorization: `Bearer ${secret}` } });
    const body = await r.json();
    console.log(new Date().toISOString(), r.status, JSON.stringify(body));
  } catch (err) {
    console.error(new Date().toISOString(), "could not reach", url, "-", (err as Error).message);
  }
}

async function main() {
  await tick();
  if (process.argv.includes("--once")) return;
  setInterval(() => void tick(), 60_000);
}
void main();
