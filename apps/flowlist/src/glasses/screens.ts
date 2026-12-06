import type { Checklist } from "../checklist/model";
import { isFinished, positionOf, type RunState } from "../checklist/run";
import { counts } from "../cockpit/model";
import type { Locale } from "../i18n";
import { t } from "../messages";
import { footer } from "./footer";
import type { TodayRow } from "../routine/today";
import type { FlowView } from "./view";

/**
 * The text pages besides the run (QUS v1): the start page with at most three
 * entries and the task list of at most five rows. The overview is the cockpit
 * image (src/cockpit), not text.
 *
 * Every page is the same three parts: a header `Modus · ● live`, a body, and
 * ONE footer line with the gestures that do something. `headline` stays empty
 * (only the run page draws a big step picture).
 */

/** Rows a list shows at most (QUS 1.3). */
export const VISIBLE_ROWS = 5;
/** Characters that fit across the 576 px display in its proportional font. */
export const LINE_WIDTH = 56;

export type StartRow = { readonly kind: "run" } | { readonly kind: "today" } | { readonly kind: "cockpit" };

/**
 * The entries of the start page: always the same three, or none while there is no list. The step list
 * ("Aufgaben") hangs under the overview (swipe there), so "Heute" fits in the three.
 */
export function startRows(list: Checklist): StartRow[] {
  if (list.steps.length === 0) return [];
  return [{ kind: "run" }, { kind: "today" }, { kind: "cockpit" }];
}

/** What the "Heute" entry says: routines done of due today, and how many lists there are. */
export interface TodaySummary {
  readonly done: number;
  readonly due: number;
  readonly lists: number;
  /** Streak of the list on the glasses, when it is a routine. */
  readonly streak?: number;
}

/** Shortens text to `width`, marking the cut. */
export function fit(text: string, width: number = LINE_WIDTH): string {
  if (text.length <= width) return text;
  return width <= 1 ? text.slice(0, Math.max(0, width)) : text.slice(0, width - 1).trimEnd() + "…";
}

/** `Aufgaben · ● live` (QUS 1.1): the mode, a dot while live. FlowList lives on the phone, so it is always live. */
export function headerLine(locale: Locale, title: string): string {
  return `${title} · ● ${t(locale, "g.live")}`;
}

function startLabel(row: StartRow, list: Checklist, state: RunState, locale: Locale, today: TodaySummary): string {
  const c = counts(list, state);
  switch (row.kind) {
    case "run": {
      const where = isFinished(state) ? t(locale, "g.runDone") : `${positionOf(list, state)}/${list.steps.length}`;
      return `${t(locale, "g.start.run")} · ${list.title} · ${where}`;
    }
    case "today":
      return `${t(locale, "g.start.today")} · ${today.due > 0 ? t(locale, "g.todayCount", { done: today.done, due: today.due }) : (today.lists === 1 ? t(locale, "g.todayList") : t(locale, "g.todayLists", { n: today.lists }))}`;
    case "cockpit": {
      const status = c.finished || c.open === 0 ? t(locale, "g.cockpitDone") : t(locale, "g.cockpitOpen", { n: c.open });
      return `${t(locale, "g.start.cockpit")} · ${today.streak !== undefined ? t(locale, "g.t.streak", { n: today.streak }) : status}`;
    }
  }
}

/** The start page: three big entries, the cursor is a dot. */
export function startView(list: Checklist, state: RunState, cursor: number, locale: Locale, today: TodaySummary = { done: 0, due: 0, lists: 1 }): FlowView {
  const header = headerLine(locale, t(locale, "g.title"));
  const rows = startRows(list);
  if (rows.length === 0) {
    return { header, headline: "", body: [t(locale, "g.empty.1"), t(locale, "g.empty.2")], footer: footer(locale, {}, "exit") };
  }
  const at = Math.min(Math.max(0, cursor), rows.length - 1);
  return {
    header,
    headline: "",
    body: rows.map((row, index) => fit((index === at ? "● " : "  ") + startLabel(row, list, state, locale, today))),
    footer: footer(locale, { tap: t(locale, "g.v.open"), swipe: t(locale, "g.v.pick") }, "exit"),
  };
}

/** The window of `total` rows around the cursor: where it starts. */
export function windowStart(total: number, cursor: number, rows: number): number {
  return Math.max(0, Math.min(cursor - Math.floor(rows / 2), total - rows));
}

/** The task list: the steps, five rows at most. `●` marks the cursor, `→` the step to do now, `—` a step that is finished. */
export function tasksView(list: Checklist, state: RunState, cursor: number, locale: Locale): FlowView {
  const header = headerLine(locale, t(locale, "g.s.tasks"));
  if (list.steps.length === 0) {
    return { header, headline: "", body: [t(locale, "g.empty.1"), t(locale, "g.empty.2")], footer: footer(locale, {}, "back") };
  }
  const at = Math.min(Math.max(0, cursor), list.steps.length - 1);
  const first = windowStart(list.steps.length, at, VISIBLE_ROWS);
  const body = list.steps.slice(first, first + VISIBLE_ROWS).map((step, index) => {
    const status = state.status[step.id];
    const mark = status === "done" || status === "skipped" ? "— " : step.id === state.currentId ? "→ " : "  ";
    return fit((first + index === at ? "● " : "  ") + mark + step.text);
  });
  return {
    header,
    headline: "",
    body,
    footer: footer(locale, { tap: t(locale, "g.v.run"), ...(list.steps.length > 1 ? { swipe: t(locale, "g.v.scroll") } : {}) }, "back"),
  };
}

/** One row of the "Heute" page: `● → Morgenroutine · 07:00 · erledigt · Serie 5`. */
export function todayLabel(row: TodayRow, active: boolean, locale: Locale): string {
  const parts = [(active ? "→ " : "") + row.list.title];
  const stats = row.stats;
  if (stats) {
    if (row.due) {
      if (stats.routine.time) parts.push(stats.routine.time);
      parts.push(t(locale, row.doneToday ? "g.t.done" : "g.t.open"));
    } else {
      parts.push(t(locale, "g.t.notToday"));
    }
    if (stats.streak > 0) parts.push(t(locale, "g.t.streak", { n: stats.streak }));
  } else if (row.doneToday) {
    parts.push(t(locale, "g.t.done"));
  }
  return parts.join(" · ");
}

/**
 * The "Heute" page: today's routines first (by time), then every other list, five rows at most.
 * Tap runs the list under the dot; this is where the glasses switch lists without the phone.
 */
export function todayView(rows: readonly TodayRow[], activeId: string | null, cursor: number, locale: Locale): FlowView {
  const due = rows.filter((row) => row.due);
  const done = due.filter((row) => row.doneToday).length;
  const header = headerLine(locale, due.length > 0 ? `${t(locale, "g.s.today")} · ${done}/${due.length}` : t(locale, "g.s.today"));
  if (rows.length === 0) {
    return { header, headline: "", body: [t(locale, "g.empty.1"), t(locale, "g.empty.2")], footer: footer(locale, {}, "back") };
  }
  const at = Math.min(Math.max(0, cursor), rows.length - 1);
  const first = windowStart(rows.length, at, VISIBLE_ROWS);
  const body = rows.slice(first, first + VISIBLE_ROWS).map((row, index) =>
    fit((first + index === at ? "● " : "  ") + todayLabel(row, row.list.id === activeId, locale)));
  return {
    header,
    headline: "",
    body,
    footer: footer(locale, { tap: t(locale, "g.v.start"), ...(rows.length > 1 ? { swipe: t(locale, "g.v.pick") } : {}) }, "back"),
  };
}
