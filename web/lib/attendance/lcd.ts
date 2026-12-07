/** 20×4 LCD text helpers. Every line the engine returns goes through lcd(). */
import { formatInTimeZone } from "date-fns-tz";

export const LCD_COLS = 20;
export const TZ = "Africa/Kigali";

/** Exactly 4 lines, each trimmed and cut to 20 characters (the HD44780 has no ✓ etc., so ASCII only). */
export function lcd(...lines: (string | null | undefined)[]): [string, string, string, string] {
  const clean = (s: string | null | undefined) =>
    (s ?? "")
      .normalize("NFKD")
      .replace(/[^\x20-\x7E]/g, "")
      .trim()
      .slice(0, LCD_COLS);
  return [clean(lines[0]), clean(lines[1]), clean(lines[2]), clean(lines[3])];
}

/** "ENGLISH 101" (name shortened so the code always fits) */
export function courseLine(name: string, code: string): string {
  const room = LCD_COLS - code.length - 1;
  return `${name.toUpperCase().slice(0, room).trim()} ${code}`;
}

/** "Jean Mugisha" → "Jean MUGISHA" */
export function lcdName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].toUpperCase().slice(0, LCD_COLS);
  const [first, ...rest] = parts;
  return `${first} ${rest.join(" ").toUpperCase()}`.slice(0, LCD_COLS);
}

/** "Jean Mugisha" → "Jean M." */
export function shortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, LCD_COLS);
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`.slice(0, LCD_COLS);
}

/** 08:03 in Kigali */
export const hhmm = (d: Date) => formatInTimeZone(d, TZ, "HH:mm");

/** 4h 55m */
export function duration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(min / 60);
  return h > 0 ? `${h}h ${String(min % 60).padStart(2, "0")}m` : `${min}m`;
}
