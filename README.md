# BioFRID — IoT biometric & RFID attendance with random fingerprint verification

Final-year project. Students tap an RFID card; the server randomly (and on suspicious
patterns) asks for a fingerprint too, so lending a card to a friend gets caught.

| Folder | What |
|---|---|
| `web/` | Next.js website: landing page, admin / instructor / student portals, device API, simulator |
| `firmware/` | ESP32 firmware (PlatformIO), written in phases F1–F5 |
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

### Environment variables (`web/.env.local`)

`web/.env.example` lists them all with comments. Never commit `.env.local`.

| Variable | Used for | Secret |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser + server Supabase client | no |
| `SUPABASE_SECRET_KEY` | service role, server only (device API, scheduled jobs, account creation) | **yes** |
| `SUPABASE_PROJECT_REF`, `SUPABASE_ACCESS_TOKEN` | `db:migrate`, `auth:configure` (Management API) | **token: yes** |
| `NEXT_PUBLIC_SITE_URL`, `AUTH_EXTRA_REDIRECT_URLS` | links in emails, allowed auth redirects | no |
| `DEV_TEST_CLOCK` | accept `X-Test-Clock` / `X-Force-Verify` (simulator, tests). **false in production** | no |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_NAME` | Gmail SMTP with an App Password | **pass: yes** |
| `DEMO_PASSWORD` | password of the three seeded demo accounts | **yes** |
| `SIM_DEVICE_KEY` | written by `npm run seed`: key of "Room B Device" for the CLI simulator and tests | **yes** |
| `CRON_SECRET`, `APP_URL` | `/api/cron/tick` bearer secret; base URL for `npm run jobs` | **secret: yes** |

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
| `npm test` | Vitest unit tests: rules engine, offline mode, CSV, scheduled-job checks, experiment results (113 tests) |
| `npm run test:coverage` | Same, with a coverage report |
| `npm run db:migrate` | Apply new files from `supabase/migrations/` (each runs once) |
| `npm run db:migrate -- --list` | Show applied / pending migrations |
| `npm run auth:configure` | Push auth + SMTP settings to Supabase |
| `npm run mail:test` | Send one test email to `SMTP_USER` |
| `npm run seed` | Reset demo data; prints logins and saves the device key as `SIM_DEVICE_KEY` |
| `npm run check:rls` | Sign in as each role and count what RLS lets it see |
| `npm run sim -- demo --date 2027-01-11` | Command-line device: runs a whole class against the API, then removes it (see below) |
| `npm run test:api` | Integration tests (23: device API, scheduled jobs, experiment mode) against the running dev server and database; removes its test data (audit entries stay) |
| `npm run jobs` | Runs the scheduled jobs every minute via `/api/cron/tick` (`-- --once` for a single run) |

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

## Device simulator (testing without the hardware)

Sign in as the admin and open **Device simulator** (`/dev/simulator`). It is a software copy of
the classroom device and calls the real `/api/device/*` endpoints, so everything it does is
saved like a real scan.

- **LCD, LEDs, buzzer and keypad** behave like the ESP32 firmware: `*` opens the instructor
  menu (scan a finger, then `1200#` for the check-out time or `9#` for high security).
- **People at the reader**: tap anyone's card or scan their finger, or type any card UID. When
  the device asks for a fingerprint, choose the card owner (verified), someone else (borrowed
  card → suspected proxy), "finger not in sensor", or "no finger" (time out).
- **Device clock** (development only): set any date and time, e.g. a Monday at 07:55, to test the
  check-in windows. **Force verification** makes every card tap ask for a finger.
- **Go offline**: the device decides with the same rules engine, using its saved `/config`, and
  queues events in the browser (as the ESP32 does on its SD card). **Go online** sends the queue
  to `/events/batch` and shows how the server re-checked each event.
- **Commands from the website** (enroll fingerprint, read card, delete…) arrive here; finish them
  with success or failure.
- **Requests** lists every call with the server's reply and the response time.

The device key never reaches the browser: the page talks to `/api/sim/call`, which adds the key
on the server. The seeded device uses `SIM_DEVICE_KEY`; for another device, paste its key once.

Command line, same endpoints (`npm run dev` must be running):

```bash
npm run sim -- config
npm run sim -- tap A1B2C3D4 --date 2027-01-11 --at 08:03 --force
npm run sim -- finger 2 --date 2027-01-11 --at 07:58
npm run sim -- demo --date 2027-01-11          # a full class, then cleans up (--keep to keep it)
```

## Admin pages

| Page | What it does |
|---|---|
| Dashboard | Today's classes (not started / open / closed), instructor-late and suspected-proxy alerts, devices online/offline with queue length, today's attendance %. |
| People | Students, instructors and admins: add one, or **import students from CSV** (`full_name, email, programme`, optional `year, phone`; a template is on the page). Registration numbers (`2026/BSE/001`) and staff numbers (`STF/001`) are generated automatically; department and programme are chosen from a list. Each person's page assigns a **card** (tap it on a device, or type the UID) and **enrolls fingerprints** per device. |
| Courses | Code (typed on the keypad), name, instructor, enrolled students (pick or paste reg numbers), and per-course settings that override the global ones. |
| Timetable | Weekly grid per room. A room can't be double-booked. |
| Proxy review | Failed fingerprint checks with the evidence (whose finger matched, why the check was asked for). **Confirm** counts the class as absent; **clear** restores it and lifts the card flag. Both need a note and are audit-logged. |
| Devices | Rooms and devices. A new device's key is shown **once**; "New key" replaces it and the old key stops working at once. Commands: sync time, download roster, restart, erase the sensor (type `EMPTY`). Disabling a device makes the server refuse it. |
| Settings | Check-in windows and verification settings (rate, timeout, rapid-tap window, flagged sessions). |

## Instructor and student portals

| Who | Page | What it does |
|---|---|---|
| Instructor | Today | Today's classes; a "Live" banner links to the class that is open now. |
| Instructor | Live session | Students appear as they tap (Supabase Realtime): on time, late, not here, suspected proxy, checked out, plus the reader's activity. While the class is open: set the check-out time, switch high security, or **close the class from the website** when the reader is down. After closing: **Adjust** a student's status with a reason. |
| Instructor | My courses | Sessions held, teaching time, each student's attendance %, and **Export CSV** (one column per session). |
| Instructor | Proxy reviews | Failed fingerprint checks in their own classes; confirm or clear with a note. |
| Student | My attendance | % per course and overall, a warning below the threshold, history filterable by course, and records under proxy review. Updates live. |

Admins see the same live session page at `/admin/sessions/<id>` (linked from the dashboard's today table).
Everything done on the website goes through the same rules engine as the reader and is audit-logged with `via: "web"`.

### Adding a real device

1. Devices → **Add device**, choose its room, copy the key.
2. Put the key, the Wi-Fi details and the server address in `firmware/src/secrets.h` and upload the
   firmware (see [Firmware](#firmware-esp32)).
3. The device appears online within a minute. Enroll fingerprints from each person's page.

## Scheduled jobs

Auto-close of classes never closed on the reader (at scheduled end + check-out grace, `closed_by = system`),
"class not opened" alerts (start + `instructor_late_alert_min`), timing out fingerprint checks the reader
never answered (they become suspected proxies), and a "reader offline during a class" alert.

They run in three ways; all are safe to overlap:

- on every device heartbeat (at most once per 30 s), so a working reader keeps them going;
- `GET /api/cron/tick` with `Authorization: Bearer <CRON_SECRET>`: point any scheduler at it every minute
  (Vercel Cron, cron-job.org, or `* * * * * curl -s -H "Authorization: Bearer …" https://<site>/api/cron/tick`);
- `npm run jobs` on the machine running the site.

Set `CRON_SECRET` (at least 16 random characters) in `web/.env.local` and in the host's environment.

## Reports, alerts, audit log

- **Reports** (`/admin/reports`): per course, per student (with an "only below the threshold" filter),
  instructor punctuality and teaching hours, proxy attempts (by student, course and trigger) and
  verification statistics (rate actually applied, triggers, pass/fail/timeout, average seconds per student
  for card only, card + fingerprint and fingerprint only). Any date range; **CSV** (main table) and
  **PDF** (everything) export.
- **Alerts** (`/admin/alerts`, `/instructor/alerts`): filter by type, mark read, link to the class.
- **Audit log** (`/admin/audit`): every change with who, what and the before/after values; filter by area,
  person and dates. It is append-only: the app never edits or deletes entries.

## Experiments (proxy detection test)

`/admin/experiments` measures the random fingerprint check for the project report.

1. **Start a run**: give it a name, a verification rate (e.g. 20%) and, optionally, one open class.
   Only one run can be active. While it runs, every scan is tagged with the run and card taps use the
   run's rate. Devices also get the rate in `/config`, for offline decisions.
2. **Borrowed-card taps**: before a volunteer taps someone else's card, record it as a plan on the
   run page ("card of A, tapped by B"). In the simulator, choose "the next card tap is by …" instead.
   The next tap of that card is counted as shared. A tap noted on paper can be marked shared
   afterwards, from the attempts table. Every change is audit-logged.
3. **Results** (updated live): shared attempts, detected vs not detected (with a 95% confidence
   interval), cards caught vs expected, the verification rate actually applied, false alarms (an owner's
   own tap that failed the check), and average seconds per student for card only, card + fingerprint and
   fingerprint only. The chart compares the expected `1 − (1 − p)^n` with the same curve at the measured
   rate.
4. **Export**: the **PDF** has the chart, every table and the method notes. The **CSV** has the attempts,
   and the chart data is available as `?table=curve`.

The seed includes one completed pilot run, so the page shows real-looking data straight away.

## Firmware (ESP32)

The firmware in `firmware/` (PlatformIO, Arduino framework, board `esp32dev`). The wiring, pin map
and power notes are in [docs/HARDWARE.md](docs/HARDWARE.md).

**1. Secrets (never committed).** Copy the two templates and fill them in:

| File | Holds |
|---|---|
| `firmware/src/secrets.h` (from `secrets.example.h`) | `WIFI_SSID`, `WIFI_PASSWORD` (2.4 GHz network only), `SERVER_URL` (the PC's LAN address, e.g. `http://192.168.1.83:3000`, not `localhost`), `DEVICE_KEY` (Rooms & Devices → Add device, shown once) |
| `firmware/secrets.ini` (from `secrets.example.ini`) | `ota_password` for uploads over Wi-Fi, `ota_host`, `ota_host_port` |

**2. The PC must accept the device.** Open the dev server port, and the port the OTA upload uses
(firewalld shown; add `--permanent` to keep it after a reboot):

```bash
sudo firewall-cmd --zone=public --add-port=3000/tcp --add-port=40000/tcp
```

**3. Flash.** The first time by USB; after that over Wi-Fi:

```bash
cd firmware
pio run -e hwtest -t upload        # optional: hardware test menu on the Serial monitor
pio run -e device -t upload        # the attendance firmware, by USB
pio run -e device_ota -t upload    # the same, over Wi-Fi (device on, same network)
pio device monitor                 # serial log, 115200 baud
```

At boot the LCD shows a self-test (LCD, clock, RFID, fingerprint, Wi-Fi, server) and the LEDs and
buzzer are checked. Hold `*` at boot for the test menu (card UID, enroll, keypad echo, LEDs, search).
`*` + an admin finger opens the admin menu (network info, status, sync now, tests). Without Wi-Fi or
SD card the device still works: the offline queue and the saved roster go to the ESP32's flash, and
are sent to the server when it is reachable again.

## Deploy on Vercel

The website is a standard Next.js app in `web/`; the database stays on Supabase.

1. **Import the GitHub repo** in Vercel (Add New → Project) and set **Root Directory = `web`**.
   Framework and build command are detected; `web/vercel.json` runs the functions in **Dublin
   (`dub1`)**, next to the Supabase database in eu-west-1, so device replies stay well under 500 ms.
2. **Environment variables** (Project → Settings → Environment Variables), copied from `web/.env.local`:

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | as in `.env.local` |
   | `SUPABASE_SECRET_KEY` | as in `.env.local` (server only, never `NEXT_PUBLIC_`) |
   | `NEXT_PUBLIC_SITE_URL` | the Vercel address, e.g. `https://bionfc.vercel.app` (no trailing slash) |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_NAME` | as in `.env.local` |
   | `CRON_SECRET` | as in `.env.local` (16+ characters) |

   Do **not** set `DEV_TEST_CLOCK`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `SIM_DEVICE_KEY` or
   `DEMO_PASSWORD`: they are for local scripts and testing only (the test clock is ignored in
   production anyway).
3. **Deploy.** Then point Supabase Auth at the new address so password-reset links work, keeping
   localhost for development:

   ```bash
   cd web
   NEXT_PUBLIC_SITE_URL=https://bionfc.vercel.app AUTH_EXTRA_REDIRECT_URLS="http://localhost:3000/**" npm run auth:configure
   ```
4. **Point the device at it:** in `firmware/src/secrets.h` set `SERVER_URL` to the Vercel address
   (`https://…`), then `pio run -e device_ota -t upload`.
5. **Scheduled jobs** (auto-close, instructor-late alerts) run on every device heartbeat. As a backup
   when no device is online, call `GET /api/cron/tick` with `Authorization: Bearer <CRON_SECRET>`
   every minute from a free scheduler such as cron-job.org (Vercel's free plan only allows daily
   cron jobs).

## Documentation

| File | Contents |
|---|---|
| [docs/DEVICE_API.md](docs/DEVICE_API.md) | Device API contract with real request/response examples |
| [docs/RULES_ENGINE.md](docs/RULES_ENGINE.md) | Attendance and verification rules, and how they are tested |
| [docs/ERD.md](docs/ERD.md) | Database diagram (Mermaid), enums and key constraints |
| [docs/HARDWARE.md](docs/HARDWARE.md) | Parts, pin map, power budget, wiring cautions |
| [docs/TEST_RESULTS.md](docs/TEST_RESULTS.md) | Test results: software now, hardware after phase F5 |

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
