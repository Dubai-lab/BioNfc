/**
 * A software copy of the classroom device: the same state machine the ESP32 firmware runs
 * (CLAUDE.md section 12), talking to the REAL /api/device/* endpoints through /api/sim/call.
 *
 * IDLE → (card / finger) → WAIT_SERVER → RESULT (3 s) → IDLE
 *                                     ↘ VERIFY (countdown) → WAIT_SERVER → RESULT
 *                                     ↘ COURSE_CODE (keypad) → WAIT_SERVER …
 * IDLE → * → MENU_FINGER → MENU_INPUT (HHMM# or 9#) → WAIT_SERVER → RESULT
 * Commands from the website put it in ENROLL or READ_CARD until finished.
 *
 * Offline (button, or the server cannot be reached) it decides with lib/device/offline.ts and keeps
 * a queue, saved in localStorage the way the ESP32 keeps /queue.jsonl on its SD card.
 */
import type { Led, World } from "@/lib/attendance/types";
import { hhmm } from "@/lib/attendance/lcd";
import type { BatchReply, DeviceCommand, DeviceConfig, DeviceReply, QueuedEvent } from "@/lib/device/contract";
import { offlineAction, offlineScan, offlineVerify, reviveWorld, serializeWorld, worldFromConfig, type OfflinePending } from "@/lib/device/offline";

export type Credential = { type: "card" | "fingerprint"; value: string };
export type MenuAction = "set_checkout" | "high_security" | "close";

export type Screen =
  | { kind: "boot" }
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "result"; lines: string[]; until: number }
  | { kind: "verify"; token: string | null; offline: OfflinePending | null; ownerId: string | null; name: string; deadline: number; promptedAt: number; timeoutS: number }
  | { kind: "code"; credential: Credential; lines: string[]; input: string }
  | { kind: "menu_finger"; deadline: number }
  | { kind: "menu_input"; slot: number; name: string; input: string; deadline: number }
  | { kind: "enroll"; command: DeviceCommand; step: string }
  | { kind: "read_card"; command: DeviceCommand };

export interface LogEntry {
  id: number;
  at: number; // real epoch ms
  method: "GET" | "POST";
  path: string;
  status: number;
  ms: number;
  request?: unknown;
  response: unknown;
  offline?: boolean;
}

export type Clock = { mode: "real" } | { mode: "sim"; base: number; setAt: number };

export interface SimState {
  deviceId: string;
  config: DeviceConfig | null;
  online: boolean;
  queue: QueuedEvent[];
  world: World | null; // the offline picture (null while online and the queue is empty)
  screen: Screen;
  led: Led | "blink";
  beep: { n: 0 | 1 | 2; seq: number };
  commands: (DeviceCommand & { state: "new" | "working" | "done" | "failed" })[];
  log: LogEntry[];
  lastSync: BatchReply | null;
  forceVerify: boolean;
  autoPoll: boolean;
  clock: Clock;
  bootedAt: number;
  lastHeartbeat: number;
  lastPoll: number;
  lastConfig: number;
  tick: number;
  note: string | null;
}

const RESULT_MS = 3000;
const MENU_MS = 20_000;
const HEARTBEAT_MS = 60_000;
const POLL_MS = 5_000;
const CONFIG_MS = 10 * 60_000;
const BATCH_MAX = 200;
const FIRMWARE = "sim-1.0";

class ServerDown extends Error {}

const blank = (lines: string[]) => [0, 1, 2, 3].map((i) => lines[i] ?? "");

export class DeviceSim {
  private state: SimState;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private logId = 0;
  private storageKey: string;
  private stopped = false;

  constructor(deviceId: string, private devTools: boolean) {
    this.storageKey = `biofrid-sim:${deviceId}`;
    this.state = {
      deviceId, config: null, online: true, queue: [], world: null, screen: { kind: "boot" }, led: "none",
      beep: { n: 0, seq: 0 }, commands: [], log: [], lastSync: null, forceVerify: false, autoPoll: true,
      clock: { mode: "real" }, bootedAt: Date.now(), lastHeartbeat: 0, lastPoll: 0, lastConfig: 0, tick: 0, note: null,
    };
    this.load();
  }

  // ---------------------------------------------------------------- store plumbing (useSyncExternalStore)
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;
  private set(patch: Partial<SimState>) {
    if (this.stopped) return; // a request that finishes after unmount must not touch storage
    this.state = { ...this.state, ...patch };
    if ("queue" in patch || "world" in patch || "config" in patch || "online" in patch || "forceVerify" in patch || "clock" in patch || "autoPoll" in patch) this.save();
    this.listeners.forEach((l) => l());
  }

  private load() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return;
      const s = JSON.parse(raw);
      this.state = {
        ...this.state,
        config: s.config ?? null,
        queue: s.queue ?? [],
        world: s.world ? reviveWorld(s.world) : null,
        online: s.online ?? true,
        forceVerify: !!s.forceVerify && this.devTools,
        autoPoll: s.autoPoll ?? true,
        clock: this.devTools && s.clock?.mode === "sim" ? s.clock : { mode: "real" },
      };
    } catch {
      localStorage.removeItem(this.storageKey);
    }
  }
  private save() {
    const s = this.state;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify({
        config: s.config, queue: s.queue, world: s.world ? serializeWorld(s.world) : null,
        online: s.online, forceVerify: s.forceVerify, autoPoll: s.autoPoll, clock: s.clock,
      }));
    } catch {
      /* storage full or blocked: the simulator still works for this tab */
    }
  }

  // ---------------------------------------------------------------- lifecycle
  start() {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.onTick(), 250);
    void this.boot();
  }
  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async boot() {
    this.set({ screen: { kind: "boot" }, bootedAt: Date.now() });
    if (this.state.online) {
      try {
        await this.fetchConfig();
        await this.heartbeat();
        await this.pollCommands();
      } catch (e) {
        if (!(e instanceof ServerDown)) throw e;
      }
    }
    if (this.state.screen.kind === "boot") this.set({ screen: { kind: "idle" } });
  }

  async reboot() {
    this.set({ commands: [], led: "none" });
    await new Promise((r) => setTimeout(r, 800));
    await this.boot();
  }

  // ---------------------------------------------------------------- clock
  now(): Date {
    const c = this.state.clock;
    return c.mode === "real" ? new Date() : new Date(c.base + (Date.now() - c.setAt));
  }
  setClock(at: Date | null) {
    if (!this.devTools) return;
    this.set({ clock: at ? { mode: "sim", base: at.getTime(), setAt: Date.now() } : { mode: "real" } });
    if (this.state.online) void this.fetchConfig().catch(() => undefined);
  }

  // ---------------------------------------------------------------- the tick: timeouts, result expiry, background jobs
  private onTick() {
    const s = this.state;
    const now = Date.now();
    const sc = s.screen;
    if (sc.kind === "result" && now >= sc.until) this.set({ screen: { kind: "idle" }, led: "none" });
    else if (sc.kind === "verify" && now >= sc.deadline) void this.fingerForVerify(null, "timeout");
    else if ((sc.kind === "menu_finger" || sc.kind === "menu_input") && now >= sc.deadline) this.toIdle();

    const idle = sc.kind === "idle";
    if (s.online && idle) {
      if (now - s.lastHeartbeat >= HEARTBEAT_MS) void this.heartbeat().catch(() => undefined);
      else if (now - s.lastConfig >= CONFIG_MS) void this.fetchConfig().catch(() => undefined);
      else if (s.autoPoll && now - s.lastPoll >= POLL_MS) void this.pollCommands().catch(() => undefined);
      else this.startNextCommand();
    }
    // redraw once a second for the clock and countdowns
    const sec = Math.floor(now / 1000);
    if (sec !== s.tick) this.set({ tick: sec });
  }

  // ---------------------------------------------------------------- HTTP to the real device API (via the admin proxy)
  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, opts: { force?: boolean } = {}): Promise<{ status: number; json: T }> {
    const entry: LogEntry = { id: ++this.logId, at: Date.now(), method, path, status: 0, ms: 0, request: body, response: null };
    let status = 0;
    let json: unknown;
    let ms = 0;
    try {
      const res = await fetch("/api/sim/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_id: this.state.deviceId, method, path, body,
          clock: this.state.clock.mode === "sim" ? this.now().toISOString() : undefined,
          force: opts.force || undefined,
        }),
      });
      const wrapped = await res.json().catch(() => null);
      if (!res.ok || !wrapped) {
        // the simulator proxy itself refused (signed out, no key…)
        status = res.status;
        json = wrapped ?? { error: "Simulator proxy error", code: "proxy" };
      } else {
        ({ status, json, ms } = wrapped as { status: number; json: unknown; ms: number });
      }
    } catch {
      json = { error: "Browser could not reach the website", code: "network" };
    }
    this.pushLog({ ...entry, status, ms, response: json });
    if (status === 0 || status >= 500) throw new ServerDown(String((json as { code?: string })?.code ?? "down"));
    return { status, json: json as T };
  }

  private pushLog(e: LogEntry) {
    this.set({ log: [e, ...this.state.log].slice(0, 120) });
  }
  clearLog() {
    this.set({ log: [] });
  }

  // ---------------------------------------------------------------- background jobs
  async fetchConfig() {
    const { status, json } = await this.call<DeviceConfig>("GET", "/config");
    if (status === 200) this.set({ config: json, lastConfig: Date.now() });
    else this.set({ lastConfig: Date.now(), note: `Config refused: ${(json as unknown as { error?: string }).error ?? status}` });
  }

  async heartbeat() {
    const cfg = this.state.config;
    const { status, json } = await this.call<{ roster_version: number; pending_commands: number }>("POST", "/heartbeat", {
      firmware: FIRMWARE,
      wifi_rssi: -55 - Math.floor(Math.random() * 15),
      sd_free_mb: 3800,
      stored_templates: cfg?.roster.filter((r) => r.fp_slot !== null).length ?? 0,
      queue_length: this.state.queue.length,
      uptime_s: Math.floor((Date.now() - this.state.bootedAt) / 1000),
    });
    this.set({ lastHeartbeat: Date.now() });
    if (status !== 200) return;
    if (cfg && json.roster_version !== cfg.roster_version) await this.fetchConfig();
    if (json.pending_commands > 0) await this.pollCommands();
  }

  async pollCommands() {
    const { status, json } = await this.call<{ commands: DeviceCommand[] }>("GET", "/commands");
    this.set({ lastPoll: Date.now() });
    if (status !== 200) return;
    const known = new Set(this.state.commands.map((c) => c.id));
    const fresh = json.commands.filter((c) => !known.has(c.id)).map((c) => ({ ...c, state: "new" as const }));
    if (fresh.length) this.set({ commands: [...this.state.commands, ...fresh] });
    this.startNextCommand();
  }

  // ---------------------------------------------------------------- online / offline
  setOnline(online: boolean) {
    if (online === this.state.online) return;
    if (!online) {
      this.goOffline("Wi-Fi switched off");
      return;
    }
    this.set({ online: true, note: null });
    void this.syncQueue().then(() => this.fetchConfig()).then(() => this.heartbeat()).catch(() => undefined);
  }

  private goOffline(why: string) {
    const s = this.state;
    // A fresh offline picture from the latest config, unless events are still waiting to be sent
    const world = s.queue.length === 0 || !s.world ? (s.config ? worldFromConfig(s.config, this.now()) : null) : s.world;
    this.set({ online: false, world, note: why });
  }

  /** POST /events/batch, oldest first; drop each event only once the server has answered for it. */
  async syncQueue() {
    while (this.state.queue.length > 0 && this.state.online) {
      const chunk = [...this.state.queue].sort((a, b) => a.device_time.localeCompare(b.device_time)).slice(0, BATCH_MAX);
      let reply: { status: number; json: BatchReply };
      try {
        reply = await this.call<BatchReply>("POST", "/events/batch", { events: chunk });
      } catch {
        this.goOffline("Server unreachable during sync");
        return;
      }
      if (reply.status !== 200) {
        this.set({ note: `Sync refused (${reply.status})` });
        return;
      }
      const confirmed = new Set(reply.json.results.map((r) => r.event_id));
      const queue = this.state.queue.filter((e) => !confirmed.has(e.event_id));
      this.set({ queue, lastSync: reply.json, world: queue.length ? this.state.world : null });
      if (confirmed.size === 0) return; // nothing accepted: avoid a loop
    }
  }

  setForceVerify(on: boolean) {
    if (this.devTools) this.set({ forceVerify: on });
  }
  setAutoPoll(on: boolean) {
    this.set({ autoPoll: on });
  }
  clearQueue() {
    this.set({ queue: [], world: this.state.config && !this.state.online ? worldFromConfig(this.state.config, this.now()) : null });
  }

  // ---------------------------------------------------------------- feedback
  private show(lines: string[], led: Led, beep: 0 | 1 | 2) {
    this.set({
      screen: { kind: "result", lines: blank(lines), until: Date.now() + RESULT_MS },
      led,
      beep: { n: beep, seq: this.state.beep.seq + 1 },
    });
  }
  private toIdle() {
    this.set({ screen: { kind: "idle" }, led: "none" });
  }
  private get accepting() {
    const k = this.state.screen.kind;
    return k === "idle" || k === "result";
  }

  /** What a credential read costs on the real hardware (RC522 ~0.2 s, AS608 capture + search ~1.2 s). */
  private readTime(type: Credential["type"]) {
    return type === "card" ? 150 + Math.floor(Math.random() * 150) : 900 + Math.floor(Math.random() * 600);
  }

  // ---------------------------------------------------------------- inputs: card reader
  async tapCard(uid: string) {
    const card = uid.replace(/[^0-9a-f]/gi, "").toUpperCase();
    const sc = this.state.screen;
    if (sc.kind === "read_card") return this.finishReadCard(sc.command, card);
    if (!this.accepting || card.length < 8) return;
    await this.scan({ type: "card", value: card });
  }

  // ---------------------------------------------------------------- inputs: fingerprint sensor
  /** slot = the template the sensor matched, or null when the finger is not in the sensor. */
  async finger(slot: number | null) {
    const sc = this.state.screen;
    if (sc.kind === "verify") return this.fingerForVerify(slot, slot === null ? "no_match" : undefined);
    if (sc.kind === "menu_finger") {
      if (slot === null) return this.show(["Finger not found", "Try again", "", ""], "red", 2);
      const who = this.state.config?.roster.find((r) => r.fp_slot === slot);
      this.set({ screen: { kind: "menu_input", slot, name: who?.name_short ?? `Slot ${slot}`, input: "", deadline: Date.now() + MENU_MS }, beep: { n: 1, seq: this.state.beep.seq + 1 } });
      return;
    }
    if (!this.accepting) return;
    if (slot === null) return this.show(["Finger not found", "Try again or", "tap your card", ""], "red", 2);
    await this.scan({ type: "fingerprint", value: String(slot) });
  }

  /** "No finger" within the limit: the device waits out the countdown, then reports a timeout. */
  async noFinger() {
    if (this.state.screen.kind === "verify") await this.fingerForVerify(null, "timeout");
  }

  // ---------------------------------------------------------------- inputs: keypad
  async key(k: string) {
    const sc = this.state.screen;
    if (sc.kind === "code") {
      if (k === "*") return this.toIdle();
      if (k === "#") return sc.input ? this.scan(sc.credential, sc.input) : undefined;
      if (/\d/.test(k) && sc.input.length < 6) this.set({ screen: { ...sc, input: sc.input + k } });
      return;
    }
    if (sc.kind === "menu_finger") {
      if (k === "*") this.toIdle();
      return;
    }
    if (sc.kind === "menu_input") {
      if (k === "*") return this.toIdle();
      if (/\d/.test(k) && sc.input.length < 4) return this.set({ screen: { ...sc, input: sc.input + k, deadline: Date.now() + MENU_MS } });
      if (k === "#") {
        if (sc.input === "9") return this.action(sc.slot, "high_security");
        if (/^\d{3,4}$/.test(sc.input)) return this.action(sc.slot, "set_checkout", sc.input.padStart(4, "0"));
        return this.set({ screen: { ...sc, input: "" } });
      }
      return;
    }
    if (sc.kind === "enroll" || sc.kind === "read_card") {
      if (k === "*") await this.cancelCommand(sc.command);
      return;
    }
    if (this.accepting && k === "*") {
      this.set({ screen: { kind: "menu_finger", deadline: Date.now() + MENU_MS }, led: "none" });
    }
  }

  // ---------------------------------------------------------------- the flows
  private async scan(credential: Credential, keypadInput?: string) {
    const eventId = crypto.randomUUID();
    const at = this.now();
    const durationMs = this.readTime(credential.type);
    if (this.state.online) {
      this.set({ screen: { kind: "busy" }, led: "none" });
      try {
        const { status, json } = await this.call<DeviceReply>(
          "POST", "/scan",
          { event_id: eventId, credential, device_time: at.toISOString(), duration_ms: durationMs, ...(keypadInput ? { keypad_input: keypadInput } : {}) },
          { force: this.state.forceVerify },
        );
        if (status !== 200) return this.show(["Device error", String((json as unknown as { code?: string }).code ?? status).slice(0, 20), "See request log", ""], "red", 2);
        return this.onReply(json, credential);
      } catch {
        this.goOffline("Server unreachable: working offline");
        // fall through: decide this same event offline
      }
    }
    this.scanOffline(eventId, at, credential, keypadInput, durationMs);
  }

  private onReply(r: DeviceReply, credential: Credential) {
    if (r.result === "VERIFY_REQUIRED" && r.verify_token) {
      const owner = credential.type === "card" ? this.state.config?.roster.find((p) => p.card_uid === credential.value) : null;
      const timeoutS = r.verify_timeout_s ?? 10;
      this.set({
        screen: { kind: "verify", token: r.verify_token, offline: null, ownerId: owner?.person_id ?? null, name: r.lcd[2] ?? "", deadline: Date.now() + timeoutS * 1000, promptedAt: Date.now(), timeoutS },
        led: "blink",
        beep: { n: 1, seq: this.state.beep.seq + 1 },
      });
      return;
    }
    if (r.result === "NEED_COURSE_CODE") {
      this.set({ screen: { kind: "code", credential, lines: blank(r.lcd), input: "" }, led: "none", beep: { n: 1, seq: this.state.beep.seq + 1 } });
      return;
    }
    this.show(r.lcd, r.led, r.beep);
    if (r.result === "SESSION_OPENED" || r.result === "SESSION_CLOSED" || r.result === "ACTION_DONE") void this.fetchConfig().catch(() => undefined);
  }

  private scanOffline(eventId: string, at: Date, credential: Credential, keypadInput: string | undefined, durationMs: number) {
    const cfg = this.state.config;
    if (!cfg) return this.show(["OFFLINE", "No saved config", "Connect once to", "download it"], "red", 2);
    const world = this.state.world ?? worldFromConfig(cfg, at);
    const step = offlineScan(world, cfg, { eventId, at, credential, keypadInput, forceVerify: this.state.forceVerify, durationMs });
    this.set({ world: step.world, queue: step.event ? [...this.state.queue, step.event] : this.state.queue });
    const o = step.outcome;
    if (step.pending && o.verify) {
      const owner = cfg.roster.find((p) => p.card_uid === credential.value);
      const timeoutS = o.verify.timeoutS;
      this.set({
        screen: { kind: "verify", token: null, offline: step.pending, ownerId: owner?.person_id ?? null, name: o.lcd[2], deadline: Date.now() + timeoutS * 1000, promptedAt: Date.now(), timeoutS },
        led: "blink",
        beep: { n: 1, seq: this.state.beep.seq + 1 },
      });
      return;
    }
    if (o.result === "NEED_COURSE_CODE") {
      this.set({ screen: { kind: "code", credential, lines: blank(o.lcd), input: "" }, beep: { n: 1, seq: this.state.beep.seq + 1 } });
      return;
    }
    this.show(o.lcd, o.led, o.beep);
  }

  private async fingerForVerify(slot: number | null, reason?: "timeout" | "no_match") {
    const sc = this.state.screen;
    if (sc.kind !== "verify") return;
    const durationMs = reason === "timeout" ? sc.timeoutS * 1000 : Date.now() - sc.promptedAt;
    this.set({ screen: { kind: "busy" }, led: "none" });

    if (sc.offline) {
      const cfg = this.state.config!;
      const at = new Date(this.now().getTime() - (Date.now() - sc.promptedAt) + durationMs);
      const step = offlineVerify(this.state.world!, cfg, sc.offline, { at, slot, reason });
      this.set({ world: step.world, queue: step.event ? [...this.state.queue, step.event] : this.state.queue });
      return this.show(step.outcome.lcd, step.outcome.led, step.outcome.beep);
    }
    try {
      const { status, json } = await this.call<DeviceReply>("POST", "/verify", {
        event_id: crypto.randomUUID(), verify_token: sc.token, fingerprint_slot: slot, ...(reason ? { reason } : {}), duration_ms: durationMs,
      });
      if (status !== 200) return this.show(["Device error", String((json as unknown as { code?: string }).code ?? status).slice(0, 20), "", ""], "red", 2);
      this.show(json.lcd, json.led, json.beep);
    } catch {
      // The server keeps the pending verification; it expires as a timeout there.
      this.goOffline("Server unreachable during verification");
      this.show(["Server unreachable", "Verification not", "sent. Tap again", "OFFLINE"], "red", 2);
    }
  }

  private async action(slot: number, action: MenuAction, value?: string) {
    const eventId = crypto.randomUUID();
    const at = this.now();
    if (this.state.online) {
      this.set({ screen: { kind: "busy" } });
      try {
        const { status, json } = await this.call<DeviceReply>("POST", "/instructor/action", { event_id: eventId, fingerprint_slot: slot, action, ...(value ? { value } : {}) });
        if (status !== 200) return this.show(["Device error", String((json as unknown as { code?: string }).code ?? status).slice(0, 20), "", ""], "red", 2);
        this.show(json.lcd, json.led, json.beep);
        if (json.result === "ACTION_DONE" || json.result === "SESSION_CLOSED") void this.fetchConfig().catch(() => undefined);
        return;
      } catch {
        this.goOffline("Server unreachable: working offline");
      }
    }
    const cfg = this.state.config;
    if (!cfg) return this.show(["OFFLINE", "No saved config", "", ""], "red", 2);
    const step = offlineAction(this.state.world ?? worldFromConfig(cfg, at), cfg, { eventId, at, slot, action, value });
    this.set({ world: step.world, queue: step.event ? [...this.state.queue, step.event] : this.state.queue });
    this.show(step.outcome.lcd, step.outcome.led, step.outcome.beep);
  }

  // ---------------------------------------------------------------- commands from the website
  private startNextCommand() {
    if (this.state.screen.kind !== "idle") return;
    const next = this.state.commands.find((c) => c.state === "new");
    if (!next) return;
    if (next.type === "ENROLL") {
      this.markCommand(next.id, "working");
      this.set({ screen: { kind: "enroll", command: next, step: "Place finger" }, led: "blink" });
      void this.call("POST", `/commands/${next.id}/result`, { status: "in_progress" }).catch(() => undefined);
    } else if (next.type === "READ_CARD") {
      this.markCommand(next.id, "working");
      this.set({ screen: { kind: "read_card", command: next }, led: "blink" });
      void this.call("POST", `/commands/${next.id}/result`, { status: "in_progress" }).catch(() => undefined);
    } else if (next.type === "SYNC_TIME" || next.type === "SYNC_ROSTER" || next.type === "REBOOT") {
      this.markCommand(next.id, "working");
      void this.runSimpleCommand(next);
    }
    // DELETE_FINGERPRINT / EMPTY_DATABASE wait for the operator in the commands panel
  }

  private markCommand(id: string, state: SimState["commands"][number]["state"]) {
    this.set({ commands: this.state.commands.map((c) => (c.id === id ? { ...c, state } : c)) });
  }

  private async runSimpleCommand(c: DeviceCommand) {
    try {
      await this.call("POST", `/commands/${c.id}/result`, { status: "done" });
      this.markCommand(c.id, "done");
      if (c.type === "SYNC_ROSTER") await this.fetchConfig();
      if (c.type === "SYNC_TIME") this.show(["Time synced", hhmm(this.now()), "", ""], "green", 1);
      if (c.type === "REBOOT") await this.reboot();
    } catch {
      this.markCommand(c.id, "new");
    }
  }

  /** Operator buttons in the commands panel. */
  async completeCommand(id: string, ok: boolean, error?: string) {
    const c = this.state.commands.find((x) => x.id === id);
    if (!c) return;
    if (c.type === "ENROLL" && ok) return this.enrollSequence(c);
    try {
      const stored = this.state.config?.roster.filter((r) => r.fp_slot !== null).length ?? 0;
      const data = c.type === "EMPTY_DATABASE" ? { stored_templates: 0 } : c.type === "DELETE_FINGERPRINT" ? { stored_templates: Math.max(0, stored - 1) } : undefined;
      const { json } = await this.call<{ ok: boolean; lcd?: string[] }>("POST", `/commands/${c.id}/result`, ok ? { status: "done", ...(data ? { data } : {}) } : { status: "failed", error: error ?? "Failed on the device" });
      this.markCommand(c.id, ok ? "done" : "failed");
      this.show(json.lcd ?? (ok ? ["Done", "", "", ""] : ["Failed", error ?? "", "", ""]), ok && json.ok !== false ? "green" : "red", ok && json.ok !== false ? 1 : 2);
      if (ok) void this.fetchConfig().catch(() => undefined);
    } catch {
      this.markCommand(c.id, "new");
      this.toIdle();
    }
  }

  private async enrollSequence(c: DeviceCommand) {
    const steps = ["Remove finger", "Place same finger", "Saving..."];
    for (const step of steps) {
      this.set({ screen: { kind: "enroll", command: c, step } });
      await new Promise((r) => setTimeout(r, 700));
    }
    try {
      const stored = (this.state.config?.roster.filter((r) => r.fp_slot !== null).length ?? 0) + 1;
      const { json } = await this.call<{ ok: boolean; lcd?: string[] }>("POST", `/commands/${c.id}/result`, { status: "done", data: { stored_templates: stored } });
      this.markCommand(c.id, "done");
      this.show(json.lcd ?? ["Fingerprint saved", "", "", ""], "green", 1);
      void this.fetchConfig().catch(() => undefined);
    } catch {
      this.markCommand(c.id, "new");
      this.toIdle();
    }
  }

  private async finishReadCard(c: DeviceCommand, uid: string) {
    if (uid.length < 8) return;
    try {
      const { json } = await this.call<{ ok: boolean; lcd?: string[] }>("POST", `/commands/${c.id}/result`, { status: "done", data: { uid } });
      this.markCommand(c.id, json.ok ? "done" : "failed");
      this.show(json.lcd ?? ["Card saved", uid, "", ""], json.ok ? "green" : "red", json.ok ? 1 : 2);
      if (json.ok) void this.fetchConfig().catch(() => undefined);
    } catch {
      this.markCommand(c.id, "new");
      this.toIdle();
    }
  }

  private async cancelCommand(c: DeviceCommand) {
    await this.completeCommand(c.id, false, "Cancelled on the device");
  }

  // ---------------------------------------------------------------- what the LCD shows right now
  lcdLines(): string[] {
    const s = this.state;
    const sc = s.screen;
    const status = this.statusLine();
    switch (sc.kind) {
      case "boot":
        return ["BioFRID", "Starting...", "", status];
      case "busy":
        return ["", "Please wait...", "", status];
      case "result":
        return sc.lines;
      case "verify": {
        const left = Math.max(0, Math.ceil((sc.deadline - Date.now()) / 1000));
        return ["Verify identity", "Place finger:", sc.name, `${left}s`];
      }
      case "code":
        return [sc.lines[0], sc.lines[1], sc.lines[3], `> ${sc.input}_`];
      case "menu_finger":
        return ["Instructor menu", "Scan your finger", "", "* = cancel"];
      case "menu_input":
        return [sc.name, "HHMM# = check-out", "9# = high security", `> ${sc.input}_`];
      case "enroll":
        return [`Enroll: ${sc.command.payload?.display_name ?? ""}`, sc.step, `Slot ${sc.command.payload?.slot ?? "?"}`, "* = cancel"];
      case "read_card":
        return ["Tap card for", sc.command.payload?.display_name ?? "", "", "* = cancel"];
      case "idle": {
        const open = this.openSession();
        return [
          open ? open.title : (s.config?.device.room ?? s.config?.device.name ?? "BioFRID"),
          "Tap card or finger",
          open ? (open.checkout ? `Check-out ${open.checkout}` : "Class open") : "",
          status,
        ];
      }
    }
  }

  private statusLine() {
    const t = hhmm(this.now());
    const right = this.state.online ? "WiFi" : `OFFLINE Q${this.state.queue.length}`;
    return `${t}${" ".repeat(Math.max(1, 20 - t.length - right.length))}${right}`;
  }

  /** The class currently open in this room, if the device knows of one. */
  openSession(): { title: string; checkout: string | null } | null {
    const s = this.state;
    if (!s.online && s.world) {
      const sess = s.world.sessions.find((x) => !x.closedAt);
      if (!sess) return null;
      const from = sess.checkoutFrom ?? sess.scheduledEnd;
      return { title: `${sess.courseName.toUpperCase()} ${sess.courseCode}`.slice(0, 20), checkout: hhmm(from) };
    }
    // config.today is for the device's date (it is re-fetched when the clock moves)
    const t = s.config?.today.find((x) => x.session?.status === "open");
    if (!t?.session) return null;
    return { title: `${t.course_name.toUpperCase()} ${t.course_code}`.slice(0, 20), checkout: hhmm(new Date(t.session.checkout_from)) };
  }
}
