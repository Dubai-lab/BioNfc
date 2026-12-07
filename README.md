# BioFRID — IoT biometric & RFID attendance with random fingerprint verification

Final-year project. Students tap an RFID card; the server randomly (and on suspicious
patterns) asks for a fingerprint too, so lending a card to a friend gets caught.

| Folder | What |
|---|---|
| `web/` | Next.js website: landing page, admin / instructor / student portals, device API, simulator |
| `firmware/` | ESP32 firmware (PlatformIO) — written in later phases |
| `docs/` | Device API contract, ERD, hardware notes, test results |

The full specification is in [CLAUDE.md](CLAUDE.md). The wiring is in [Wiring_Diagram.png](Wiring_Diagram.png).

## Run the website locally

Needs Node.js 20+ and a Supabase project.

```bash
cd web
npm install
cp .env.example .env.local     # then fill it in (see comments in the file)
npm run db:migrate             # create tables, security rules, realtime
npm run auth:configure         # disable sign-up, Gmail SMTP, password-reset email
npm run seed                   # demo data (wipes demo data first)
npm run dev                    # http://localhost:3000
```

### Demo accounts

`npm run seed` creates one account per role. Their addresses are built from `SMTP_USER`
and they all use the password in `DEMO_PASSWORD`; both are set in `web/.env.local`, which is never
committed. The seed prints the logins when it finishes.

| Role | Sign in with |
|---|---|
| Admin | `<you>+admin@gmail.com` |
| Instructor | `<you>+instructor@gmail.com` or staff number `STF/014` |
| Student | `<you>+student@gmail.com` or reg number `2022/BSE/001` |

The `+admin`, `+instructor` and `+student` addresses are Gmail aliases, so every email
the system sends to them (password reset, welcome email) arrives in one inbox.

## Scripts (`web/`)

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run typecheck` | TypeScript check |
| `npm test` | Vitest unit tests for the rules engine (77 tests) |
| `npm run test:coverage` | Same, with a coverage report |
| `npm run db:migrate` | Apply new files from `supabase/migrations/` (each runs once) |
| `npm run db:migrate -- --list` | Show applied / pending migrations |
| `npm run auth:configure` | Push auth + SMTP settings to Supabase |
| `npm run mail:test` | Send one test email to `SMTP_USER` |
| `npm run seed` | Reset demo data; prints logins and saves the device key as `SIM_DEVICE_KEY` |
| `npm run check:rls` | Sign in as each role and count what RLS lets it see |
| `npm run test:api` | Device API integration tests (15) against the running dev server and database; cleans up after itself |

## Device API

The ESP32 (and the simulator) talks to `/api/device/*` with an `X-Device-Key` header. The full
contract, with real request/response examples, is in [docs/DEVICE_API.md](docs/DEVICE_API.md).

Quick check with the seeded key (dev server running):

```bash
cd web
KEY=$(grep ^SIM_DEVICE_KEY .env.local | cut -d= -f2-)
curl -s -H "X-Device-Key: $KEY" http://localhost:3000/api/device/config | head -c 400
```

With `DEV_TEST_CLOCK=true` (development only), the headers `X-Test-Clock` (pretend time) and
`X-Force-Verify: 1` are accepted, so you can test any class time. They are ignored in production.

## Accounts and email

- No public sign-up. The admin creates every account; a welcome email with a temporary password
  is sent through Gmail SMTP and the user must choose a new password at first sign-in.
- Students sign in with their registration number or email; instructors with their staff number or email.
- "Forgot password" sends a one-time link (valid one hour).
- Emails are queued in `email_outbox`, so Gmail's daily limit (~500) never loses a message.

## Security notes

- Row Level Security is on for every table: admins see everything, instructors only their
  courses, students only their own records. `device_keys` has no browser access at all.
- The Supabase secret key, the access token and the SMTP password live only in `web/.env.local`
  (git-ignored). Device API keys are stored as SHA-256 hashes and shown once.
- Times are stored in UTC and shown in Kigali time (CAT, UTC+2).
