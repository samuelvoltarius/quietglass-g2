import type { Checklist } from "../checklist/model";
import { daysOf, type DoneLog } from "./log";
import { dayKey, isDue, minuteOfDay, routineStats, type Routine, type RoutineStats } from "./routine";

/**
 * The day plan: which routines are due today, which of them are done, and which list fits the
 * moment best. Pure - the glasses' "Heute" page and the phone's "Jetzt" tab both read it.
 */

export interface TodayRow {
  readonly list: Checklist;
  /** Set when the list is a routine. */
  readonly stats: RoutineStats | null;
  /** A routine due today. */
  readonly due: boolean;
  /** Run to the end today (any list). */
  readonly doneToday: boolean;
}

export function statsOf(list: Checklist, log: DoneLog, now: number): RoutineStats | null {
  return list.routine ? routineStats(list.routine, daysOf(log, list.id), now) : null;
}

/** "07:00" sorts before "21:30"; a routine without a time goes after the timed ones. */
function timeRank(routine: Routine | undefined): string {
  return routine?.time ?? "99:99";
}

/**
 * Every list once: the routines due today first (by time of day), then all others in the order
 * they were added.
 */
export function todayRows(lists: readonly Checklist[], log: DoneLog, now: number): TodayRow[] {
  const today = dayKey(now);
  const rows = lists.map((list) => {
    const stats = statsOf(list, log, now);
    return { list, stats, due: isDue(list.routine, today), doneToday: daysOf(log, list.id).includes(today) };
  });
  const due = rows.filter((row) => row.due).sort((a, b) => timeRank(a.list.routine).localeCompare(timeRank(b.list.routine)));
  return [...due, ...rows.filter((row) => !row.due)];
}

/** How many routines are due today and how many of them are done. */
export function todayCount(lists: readonly Checklist[], log: DoneLog, now: number): { done: number; due: number } {
  const today = dayKey(now);
  const due = lists.filter((list) => isDue(list.routine, today));
  return { due: due.length, done: due.filter((list) => daysOf(log, list.id).includes(today)).length };
}

/**
 * The routine that fits now: due today and not done yet; of those the one whose time came last
 * (morning routine missed, evening now: the evening one), else the next one to come. A routine
 * without a time fits any moment. Null when nothing is open today.
 */
export function routineForNow(lists: readonly Checklist[], log: DoneLog, now: number): Checklist | null {
  const today = dayKey(now);
  const open = lists.filter((list) => isDue(list.routine, today) && !daysOf(log, list.id).includes(today));
  if (open.length === 0) return null;
  const clock = minuteOfDay(now);
  const started = open.filter((list) => (list.routine?.time ?? "00:00") <= clock);
  if (started.length > 0) {
    return started.reduce((best, list) => ((list.routine?.time ?? "00:00") > (best.routine?.time ?? "00:00") ? list : best));
  }
  return open.reduce((best, list) => ((list.routine?.time ?? "99:99") < (best.routine?.time ?? "99:99") ? list : best));
}
