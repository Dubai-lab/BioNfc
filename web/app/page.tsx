import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Brand } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { getCurrentProfile } from "@/lib/auth";
import { ROLE_HOME } from "@/lib/types";
import { DeviceMock } from "./_landing/device-mock";

const TIMELINE = [
  { t: "07:50", title: "Check-in opens", body: "Ten minutes before the scheduled start, the reader starts accepting students." },
  { t: "08:00", title: "Instructor opens the class", body: "With their fingerprint — a card alone is never enough for instructor actions." },
  { t: "08:15", title: "On-time window ends", body: "Students who arrive after this are recorded as late." },
  { t: "08:30", title: "Check-in closes", body: "Later taps are refused with “Check-in closed” on the screen." },
  { t: "12:00", title: "Check-out", body: "From the time the instructor set. Leaving without checking out is flagged." },
  { t: "13:00", title: "Class closes", body: "Instructor scans again. If they forget, the system closes it and says so." },
];

const RATE = 0.2;
const SHARES = [1, 3, 5, 10, 15];
const pct = (n: number) => Math.round((1 - Math.pow(1 - RATE, n)) * 100);

const TRIGGERS = [
  ["Random", "One tap in five, decided by the server with a cryptographic random number. There is no pattern to learn."],
  ["Rapid taps", "Two different cards on the same reader within three seconds — the classic “tap for a friend” move."],
  ["Flagged card", "After a failed check, that card is verified every time for its next three sessions."],
  ["High-security class", "For exams, the instructor can switch the reader to check every single tap."],
];

const ROLES = [
  {
    name: "Administrator",
    lines: [
      "Registers students and staff, assigns cards, enrols fingerprints from the website.",
      "Builds the timetable and sets the attendance windows.",
      "Reviews suspected proxies and exports reports.",
    ],
  },
  {
    name: "Instructor",
    lines: [
      "Opens and closes class on the reader with a fingerprint.",
      "Watches attendance fill in live and gets alerted on failed checks.",
      "Corrects records with a written reason — every change is logged.",
    ],
  },
  {
    name: "Student",
    lines: [
      "Taps a card on the way in and out. Forgot the card? A fingerprint works too.",
      "Sees their own attendance per course, and a warning below 75%.",
      "Knows when a record is under review instead of finding out at exam time.",
    ],
  },
];

const PARTS = [
  ["Controller", "ESP32-WROOM-32, Wi-Fi"],
  ["Fingerprint", "AS608 optical sensor, 162 templates"],
  ["Card reader", "RC522, 13.56 MHz MIFARE / NFC"],
  ["Display", "20 × 4 character LCD, I²C"],
  ["Clock", "DS3231 real-time clock"],
  ["Storage", "micro-SD for the offline queue"],
  ["Input", "4 × 3 keypad, two LEDs, buzzer"],
];

export default async function LandingPage() {
  const profile = await getCurrentProfile().catch(() => null);

  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-border/70">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-5 sm:px-8">
          <Brand />
          <nav className="hidden items-center gap-7 text-sm text-muted-foreground md:flex">
            <a href="#class" className="hover:text-foreground">How a class runs</a>
            <a href="#verification" className="hover:text-foreground">Verification</a>
            <a href="#device" className="hover:text-foreground">The device</a>
          </nav>
          {profile ? (
            <Button asChild size="lg">
              <Link href={ROLE_HOME[profile.role]}>Open dashboard</Link>
            </Button>
          ) : (
            <Button asChild size="lg" variant="outline">
              <Link href="/login">Sign in</Link>
            </Button>
          )}
        </div>
      </header>

      <main className="flex-1">
        {/* ---------- intro ---------- */}
        <section className="mx-auto grid w-full max-w-6xl gap-14 px-5 pt-14 pb-20 sm:px-8 md:pt-20 lg:grid-cols-[1.15fr_1fr] lg:items-center">
          <div>
            <p className="font-mono text-xs tracking-[0.16em] text-muted-foreground uppercase">
              RFID + fingerprint attendance · Rwanda
            </p>
            <h1 className="mt-5 max-w-[16ch] font-serif text-[2.6rem] leading-[1.05] font-semibold tracking-tight sm:text-6xl">
              Attendance that a borrowed card can&rsquo;t fake.
            </h1>
            <p className="mt-6 max-w-[52ch] text-[1.05rem] leading-relaxed text-muted-foreground">
              Students tap a card as they walk in, which takes about a second. Every so often, and nobody knows
              when, the reader also asks for a fingerprint. Lend your card to a friend and sooner or later the
              system notices, tells the instructor, and keeps checking that card.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-x-6 gap-y-3">
              <Button asChild size="lg" className="h-10 px-4">
                <Link href={profile ? ROLE_HOME[profile.role] : "/login"}>
                  {profile ? "Go to your dashboard" : "Sign in"} <ArrowRight />
                </Link>
              </Button>
              <a href="#class" className="text-sm font-medium underline decoration-border underline-offset-4 hover:decoration-foreground">
                See how a class runs
              </a>
            </div>
          </div>
          <div className="flex justify-center lg:justify-end">
            <DeviceMock />
          </div>
        </section>

        {/* ---------- timeline ---------- */}
        <section id="class" className="scroll-mt-8 border-y border-border/70 bg-card">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8">
            <SectionHead index="01" title="A class, minute by minute">
              Example: English 101, Monday 08:00 to 13:00 in Room B. Students only tap or scan &mdash; the clock decides
              whether that means check-in, check-out, late or refused.
            </SectionHead>
            <ol className="mt-12 grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2 lg:grid-cols-3">
              {TIMELINE.map((step) => (
                <li key={step.t} className="bg-card p-6">
                  <p className="font-mono text-2xl text-primary nums">{step.t}</p>
                  <p className="mt-3 font-medium">{step.title}</p>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ---------- verification ---------- */}
        <section id="verification" className="scroll-mt-8 mx-auto w-full max-w-6xl px-5 py-20 sm:px-8">
          <SectionHead index="02" title="Why a random check is enough">
            Scanning every finger at the door is slow and queues build up. Checking a random one in five keeps the
            line moving, but a shared card still runs out of luck quickly.
          </SectionHead>

          <div className="mt-12 grid gap-12 lg:grid-cols-[1fr_1.1fr]">
            <div>
              <p className="text-sm text-muted-foreground">
                Chance a card shared <em>n</em> times is caught at least once, with checks on 20% of taps:
              </p>
              <p className="mt-3 font-mono text-sm">
                P(caught) = 1 &minus; (1 &minus; 0.2)<sup>n</sup>
              </p>
              <table className="mt-6 w-full text-sm nums">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="py-2 font-normal">Times shared</th>
                    <th className="py-2 font-normal">Caught</th>
                    <th className="w-1/2 py-2" aria-hidden />
                  </tr>
                </thead>
                <tbody>
                  {SHARES.map((n) => (
                    <tr key={n} className="border-b border-border/60">
                      <td className="py-2.5 font-mono">{n}</td>
                      <td className="py-2.5 font-mono font-medium">{pct(n)}%</td>
                      <td className="py-2.5">
                        <div className="h-1.5 rounded-full bg-muted">
                          <div className="h-1.5 rounded-full bg-primary" style={{ width: `${pct(n)}%` }} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-4 text-xs text-muted-foreground">
                The real rate is measured in experiment mode and compared with this curve.
              </p>
            </div>

            <div>
              <p className="text-sm text-muted-foreground">A tap is sent for a fingerprint check when any of these is true:</p>
              <dl className="mt-4 divide-y divide-border border-y border-border">
                {TRIGGERS.map(([k, v]) => (
                  <div key={k} className="grid gap-1 py-4 sm:grid-cols-[10rem_1fr] sm:gap-6">
                    <dt className="font-medium">{k}</dt>
                    <dd className="text-sm leading-relaxed text-muted-foreground">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-5 text-sm leading-relaxed text-muted-foreground">
                If the finger doesn&rsquo;t match the card owner, or nobody places a finger within ten seconds, the
                record is marked <span className="font-medium text-proxy">suspected proxy</span>. The instructor and
                administrator are alerted, and the record counts as absent until someone reviews it.
              </p>
            </div>
          </div>
        </section>

        {/* ---------- roles ---------- */}
        <section className="border-y border-border/70 bg-card">
          <div className="mx-auto w-full max-w-6xl px-5 py-20 sm:px-8">
            <SectionHead index="03" title="Three kinds of account">
              Nobody signs themselves up. The administrator creates every account, and new users get their login
              details by email.
            </SectionHead>
            <div className="mt-12 grid gap-10 md:grid-cols-3 md:gap-8">
              {ROLES.map((r) => (
                <div key={r.name} className="border-t-2 border-foreground pt-5">
                  <h3 className="font-serif text-xl font-semibold">{r.name}</h3>
                  <ul className="mt-4 space-y-3 text-sm leading-relaxed text-muted-foreground">
                    {r.lines.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- device ---------- */}
        <section id="device" className="scroll-mt-8 mx-auto w-full max-w-6xl px-5 py-20 sm:px-8">
          <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr]">
            <SectionHead index="04" title="One small box per classroom">
              The reader is deliberately simple. It reads a card or a finger and asks the server what that means.
              When the Wi-Fi drops, it applies the same rules on its own, stores every event on the SD card, and
              sends them once it&rsquo;s back online &mdash; where the server checks them again.
            </SectionHead>
            <table className="w-full self-start text-sm">
              <tbody>
                {PARTS.map(([k, v]) => (
                  <tr key={k} className="border-b border-border/70 first:border-t">
                    <th scope="row" className="w-36 py-3 text-left font-normal text-muted-foreground">
                      {k}
                    </th>
                    <td className="py-3">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <footer className="border-t border-border/70">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-5 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>
            <span className="font-medium text-foreground">BioFRID</span> &mdash; IoT biometric and RFID attendance with
            random fingerprint verification. Final-year project.
          </p>
          <Link href="/login" className="hover:text-foreground">
            Staff and student sign in &rarr;
          </Link>
        </div>
      </footer>
    </div>
  );
}

function SectionHead({ index, title, children }: { index: string; title: string; children: React.ReactNode }) {
  return (
    <div className="max-w-2xl">
      <p className="font-mono text-xs text-muted-foreground">{index}</p>
      <h2 className="mt-2 font-serif text-3xl font-semibold tracking-tight sm:text-[2.1rem]">{title}</h2>
      <p className="mt-4 leading-relaxed text-muted-foreground">{children}</p>
    </div>
  );
}
