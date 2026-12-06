import type { Locale } from "../i18n";

/**
 * Routines: a checklist that comes back on certain weekdays, optionally at a time of day.
 *
 * Everything here is pure and works on local calendar days written as "YYYY-MM-DD" (the phone's
 * own time zone), so a streak is counted the way the user lives it, not in UTC.
 */

export interface Routine {
  /** Weekdays the routine is due, 0 = Sunday … 6 = Saturday, sorted, at least one. */
  readonly days: readonly number[];
  /** "HH:MM" (24 h) the routine is meant for; absent = any time of the day. */
  readonly time?: string;
}

export const EVERY_DAY: readonly number[] = [0, 1, 2, 3, 4, 5, 6];
export const WORKDAYS: readonly number[] = [1, 2, 3, 4, 5];
export const WEEKEND: readonly number[] = [0, 6];

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Local calendar day of an epoch ms. */
export function dayKey(time: number): string {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Noon of a day key, so adding days never trips over a daylight-saving switch. */
function noonOf(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
}

export function addDays(key: string, delta: number): string {
  const date = noonOf(key);
  date.setDate(date.getDate() + delta);
  return dayKey(date.getTime());
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(key: string): number {
  return noonOf(key).getDay();
}

export function isDayKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && dayKey(noonOf(value).getTime()) === value;
}

export function isDue(routine: Routine | undefined, key: string): boolean {
  return routine !== undefined && routine.days.includes(weekdayOf(key));
}

/** "HH:MM" of an epoch ms. */
export function minuteOfDay(time: number): string {
  const d = new Date(time);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A stored routine as far as it is usable; anything broken means "no routine". */
export function normalizeRoutine(value: unknown): Routine | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw["days"])) return undefined;
  const days = [...new Set(raw["days"].filter((d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
  if (days.length === 0) return undefined;
  const time = typeof raw["time"] === "string" && TIME.test(raw["time"]) ? raw["time"] : undefined;
  return time === undefined ? { days } : { days, time };
}

export function sameRoutine(a: Routine | undefined, b: Routine | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.time === b.time && a.days.length === b.days.length && a.days.every((d, i) => b.days[i] === d);
}

// ---- the "@" line in a text list ---------------------------------------------------------

const DAY_WORDS: readonly (readonly string[])[] = [
  ["su", "sun", "sunday", "so", "sonntag"],
  ["mo", "mon", "monday", "montag"],
  ["tu", "tue", "tues", "tuesday", "di", "dienstag"],
  ["we", "wed", "wednesday", "mi", "mittwoch"],
  ["th", "thu", "thur", "thursday", "do", "donnerstag"],
  ["fr", "fri", "friday", "freitag"],
  ["sa", "sat", "saturday", "samstag"],
];

function dayOfWord(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  const index = DAY_WORDS.findIndex((words) => words.includes(w));
  return index === -1 ? null : index;
}

/** Days from `from` to `to` going forward through the week (Fr-Mo = Fr, Sa, Su, Mo). */
function dayRange(from: number, to: number): number[] {
  const out: number[] = [];
  for (let d = from; ; d = (d + 1) % 7) {
    out.push(d);
    if (d === to || out.length > 7) break;
  }
  return out;
}

/**
 * Reads a schedule written in plain words, German or English:
 * "daily 07:00", "täglich", "weekdays 06:30", "werktags", "Mo-Fr", "mon, wed, fri 18:00", "Wochenende 9:00".
 * Returns null when no day can be read.
 */
export function parseSchedule(text: string): Routine | null {
  let rest = text.toLowerCase().replace(/[–—]/g, "-");
  let time: string | undefined;
  const timeMatch = /\b(\d{1,2})[:.](\d{2})\b/.exec(rest);
  if (timeMatch) {
    const candidate = `${(timeMatch[1] ?? "").padStart(2, "0")}:${timeMatch[2] ?? ""}`;
    if (TIME.test(candidate)) time = candidate;
    rest = rest.replace(timeMatch[0], " ");
  }
  rest = rest.replace(/\b(um|at|uhr|every|jeden|jede|each|on|am)\b/g, " ");
  const days = new Set<number>();
  if (/\b(daily|täglich|taeglich|day|tag|everyday)\b/.test(rest)) EVERY_DAY.forEach((d) => days.add(d));
  if (/\b(weekdays?|werktags?|workdays?|wochentags?)\b/.test(rest)) WORKDAYS.forEach((d) => days.add(d));
  if (/\b(weekends?|wochenende)\b/.test(rest)) WEEKEND.forEach((d) => days.add(d));
  for (const part of rest.split(/[\s,;/+]+|\bund\b|\band\b/).filter(Boolean)) {
    const range = /^([a-zä]+)\.?-([a-zä]+)\.?$/.exec(part);
    if (range) {
      const from = dayOfWord(range[1] ?? "");
      const to = dayOfWord(range[2] ?? "");
      if (from !== null && to !== null) dayRange(from, to).forEach((d) => days.add(d));
      continue;
    }
    const day = dayOfWord(part);
    if (day !== null) days.add(day);
  }
  if (days.size === 0) return null;
  const sorted = [...days].sort((a, b) => a - b);
  return time === undefined ? { days: sorted } : { days: sorted, time };
}

const SHORT: Record<Locale, readonly string[]> = {
  de: ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

export function dayName(locale: Locale, day: number): string {
  return SHORT[locale][day] ?? "";
}

/** The days in words: "täglich", "Mo–Fr", "Wochenende", "Mo, Mi, Fr". */
export function formatDays(routine: Routine, locale: Locale): string {
  const key = routine.days.join(",");
  if (key === EVERY_DAY.join(",")) return locale === "de" ? "täglich" : "daily";
  if (key === WORKDAYS.join(",")) return locale === "de" ? "Mo–Fr" : "Mon–Fri";
  if (key === WEEKEND.join(",")) return locale === "de" ? "Wochenende" : "weekends";
  // Monday first, the way a week reads in both languages here.
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => routine.days.includes(d));
  return order.map((d) => dayName(locale, d)).join(", ");
}

/** "täglich 07:00", "Mo–Fr", … — and the line that writes it back into a text list. */
export function formatSchedule(routine: Routine, locale: Locale): string {
  return routine.time ? `${formatDays(routine, locale)} ${routine.time}` : formatDays(routine, locale);
}

// ---- streaks ------------------------------------------------------------------------------

/**
 * Due days in a row that were done, counted back from today. Today counts once it is done; while
 * it is still open the streak is not broken yet, it simply stands at yesterday's count. Days the
 * routine is not due are passed over.
 */
export function streak(routine: Routine, done: ReadonlySet<string>, today: string): number {
  let count = 0;
  let day = today;
  if (isDue(routine, day) && !done.has(day)) day = addDays(day, -1);
  for (let guard = 0; guard < 800; guard += 1) {
    if (isDue(routine, day)) {
      if (!done.has(day)) break;
      count += 1;
    }
    day = addDays(day, -1);
  }
  return count;
}

/** The longest run of due days done, at most up to today. */
export function bestStreak(routine: Routine, done: ReadonlySet<string>, today: string): number {
  const first = [...done].filter(isDayKey).sort()[0];
  if (first === undefined) return 0;
  let best = 0;
  let current = 0;
  for (let day = first, guard = 0; day <= today && guard < 3000; day = addDays(day, 1), guard += 1) {
    if (!isDue(routine, day)) continue;
    if (done.has(day)) { current += 1; best = Math.max(best, current); }
    else if (day !== today) current = 0;
  }
  return best;
}

/** One day of the week strip: done, missed (due, not done, past), today (due, open), open (due, later), off. */
export type WeekDot = "done" | "missed" | "today" | "open" | "off";

/** The monday of the week `key` lies in. */
export function weekStart(key: string): string {
  const offset = (weekdayOf(key) + 6) % 7;
  return addDays(key, -offset);
}

/**
 * The first day that can count as missed: the first day the routine was done, or today while it
 * never was. A new routine (or a new user) never starts with a week full of misses.
 */
export function sinceOf(done: ReadonlySet<string>, today: string): string {
  const first = [...done].filter(isDayKey).sort()[0];
  return first !== undefined && first < today ? first : today;
}

/** Monday to Sunday of this week. */
export function weekDots(routine: Routine, done: ReadonlySet<string>, today: string): WeekDot[] {
  const monday = weekStart(today);
  const since = sinceOf(done, today);
  return Array.from({ length: 7 }, (_, index) => {
    const day = addDays(monday, index);
    if (done.has(day) && day <= today) return "done";
    if (!isDue(routine, day) || day < since) return "off";
    if (day < today) return "missed";
    return day === today ? "today" : "open";
  });
}

/** Done / due this week (Monday to Sunday); days before the routine started do not count. */
export function weekCount(routine: Routine, done: ReadonlySet<string>, today: string): { done: number; due: number } {
  const monday = weekStart(today);
  const since = sinceOf(done, today);
  let count = 0;
  let due = 0;
  for (let index = 0; index < 7; index += 1) {
    const day = addDays(monday, index);
    if (!isDue(routine, day) || day < since) continue;
    due += 1;
    if (done.has(day) && day <= today) count += 1;
  }
  return { done: count, due };
}

export interface RoutineStats {
  readonly routine: Routine;
  readonly dueToday: boolean;
  readonly doneToday: boolean;
  readonly streak: number;
  readonly best: number;
  readonly week: readonly WeekDot[];
  readonly weekDone: number;
  readonly weekDue: number;
}

export function routineStats(routine: Routine, doneDays: readonly string[], now: number): RoutineStats {
  const today = dayKey(now);
  const done = new Set(doneDays);
  const week = weekCount(routine, done, today);
  return {
    routine,
    dueToday: isDue(routine, today),
    doneToday: done.has(today),
    streak: streak(routine, done, today),
    best: bestStreak(routine, done, today),
    week: weekDots(routine, done, today),
    weekDone: week.done,
    weekDue: week.due,
  };
}
