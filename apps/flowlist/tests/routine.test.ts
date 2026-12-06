import { describe, expect, it } from "vitest";
import {
  addDays, bestStreak, dayKey, formatSchedule, isDue, normalizeRoutine, parseSchedule, routineStats, sinceOf, streak,
  weekCount, weekDots, weekStart, weekdayOf, type Routine,
} from "../src/routine/routine";
import { daysOf, LOG_KEY, markDone, MAX_DAYS, parseLog, pruneLog } from "../src/routine/log";
import { routineForNow, todayCount, todayRows } from "../src/routine/today";
import { parseMarkdown, parsePack, scheduleLine, toPack } from "../src/checklist/parse";
import { firstRunData, parseData, restoreRun, setRoutine } from "../src/storage/persist";
import { complete, startRun } from "../src/checklist/run";
import type { Checklist } from "../src/checklist/model";
import { startView, todayLabel, todayView } from "../src/glasses/screens";
import { cockpitModel } from "../src/cockpit/model";
import { buildView } from "../src/glasses/view";
import { todayInner } from "../src/ui/phone";

// Sunday, 6 December 2026, 14:05 in the phone's own time.
const NOW = new Date(2026, 11, 6, 14, 5).getTime();
const TODAY = dayKey(NOW);
const DAILY: Routine = { days: [0, 1, 2, 3, 4, 5, 6] };
const WORK: Routine = { days: [1, 2, 3, 4, 5], time: "07:45" };
const at = (hour: number, minute = 0): number => new Date(2026, 11, 6, hour, minute).getTime();
const back = (n: number): string => addDays(TODAY, -n);

const list = (id: string, routine?: Routine, steps = 2): Checklist => ({
  id,
  title: id,
  steps: Array.from({ length: steps }, (_, i) => ({ id: `${id}-s${i + 1}`, text: `step ${i + 1}`, kind: "normal" as const })),
  ...(routine ? { routine } : {}),
});

describe("calendar days", () => {
  it("are local, add across months and know their weekday", () => {
    expect(TODAY).toBe("2026-12-06");
    expect(weekdayOf(TODAY)).toBe(0);
    expect(addDays(TODAY, 26)).toBe("2027-01-01");
    expect(addDays("2026-03-30", -2)).toBe("2026-03-28"); // across the spring clock change
    expect(weekStart(TODAY)).toBe("2026-11-30");
    expect(isDue(WORK, TODAY)).toBe(false);
    expect(isDue(WORK, "2026-12-07")).toBe(true);
  });
});

describe("schedule line", () => {
  it("reads German and English words, ranges and a time", () => {
    expect(parseSchedule("daily 07:00")).toEqual({ days: [0, 1, 2, 3, 4, 5, 6], time: "07:00" });
    expect(parseSchedule("täglich um 6.30")).toEqual({ days: [0, 1, 2, 3, 4, 5, 6], time: "06:30" });
    expect(parseSchedule("Mo-Fr")).toEqual({ days: [1, 2, 3, 4, 5] });
    expect(parseSchedule("werktags 7:15")).toEqual({ days: [1, 2, 3, 4, 5], time: "07:15" });
    expect(parseSchedule("mon, wed, fri 18:00")).toEqual({ days: [1, 3, 5], time: "18:00" });
    expect(parseSchedule("Wochenende")).toEqual({ days: [0, 6] });
    expect(parseSchedule("Fr-Mo")).toEqual({ days: [0, 1, 5, 6] });
    expect(parseSchedule("sometimes")).toBeNull();
  });

  it("writes it back the way it reads", () => {
    expect(formatSchedule({ days: [1, 2, 3, 4, 5], time: "07:45" }, "de")).toBe("Mo–Fr 07:45");
    expect(formatSchedule(DAILY, "en")).toBe("daily");
    expect(formatSchedule({ days: [0, 3] }, "de")).toBe("Mi, So");
    for (const routine of [DAILY, WORK, { days: [0, 6], time: "09:00" }, { days: [2, 4] }] as Routine[]) {
      expect(parseSchedule(scheduleLine(routine).slice(2))).toEqual(routine);
    }
  });

  it("only keeps what is usable from storage", () => {
    expect(normalizeRoutine({ days: [3, 1, 1, 9, "x"], time: "25:00" })).toEqual({ days: [1, 3] });
    expect(normalizeRoutine({ days: [] })).toBeUndefined();
    expect(normalizeRoutine("daily")).toBeUndefined();
  });
});

describe("streaks", () => {
  it("count due days done in a row; an open today does not break it yet", () => {
    const done = new Set([back(1), back(2), back(3), back(5)]);
    expect(streak(DAILY, done, TODAY)).toBe(3);
    expect(streak(DAILY, new Set([...done, TODAY]), TODAY)).toBe(4);
    expect(streak(DAILY, new Set(), TODAY)).toBe(0);
  });

  it("pass over the days a routine is not due", () => {
    // Today Sunday; workdays Mon 30.11. - Fri 4.12. all done, the weekend is off.
    const done = new Set(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-11-27"]);
    expect(streak(WORK, done, TODAY)).toBe(6);
  });

  it("remember the best run", () => {
    const done = new Set([back(10), back(9), back(8), back(7), back(1)]);
    expect(bestStreak(DAILY, done, TODAY)).toBe(4);
    expect(routineStats(DAILY, [...done], NOW)).toMatchObject({ streak: 1, best: 4, doneToday: false, dueToday: true });
  });
});

describe("the week", () => {
  it("shows done, missed, today, later and off days, Monday first", () => {
    const done = new Set(["2026-11-25", "2026-11-30", "2026-12-02"]);
    expect(weekDots(WORK, done, "2026-12-03")).toEqual(["done", "missed", "done", "today", "open", "off", "off"]);
    expect(weekCount(WORK, done, "2026-12-03")).toEqual({ done: 2, due: 5 });
  });

  it("never starts a new routine with a week full of misses", () => {
    expect(sinceOf(new Set(), TODAY)).toBe(TODAY);
    expect(weekDots(DAILY, new Set(), TODAY)).toEqual(["off", "off", "off", "off", "off", "off", "today"]);
    expect(weekCount(DAILY, new Set(), TODAY)).toEqual({ done: 0, due: 1 });
  });
});

describe("done log", () => {
  it("keeps clean, sorted, unique days per list and survives damage", () => {
    expect(LOG_KEY).toBe("quietglass.flowlist.log.v1");
    expect(parseLog('{"a":["2026-12-05","2026-12-04","2026-12-05","nope","2026-02-30"],"b":"x"}')).toEqual({ a: ["2026-12-04", "2026-12-05"] });
    expect(parseLog("{broken")).toEqual({});
    const log = markDone({}, "a", TODAY);
    expect(markDone(log, "a", TODAY)).toBe(log);
    expect(daysOf(markDone(log, "a", back(1)), "a")).toEqual([back(1), TODAY]);
    expect(pruneLog({ a: [TODAY], b: [TODAY] }, ["a"])).toEqual({ a: [TODAY] });
    const many = Array.from({ length: MAX_DAYS + 5 }, (_, i) => back(i));
    expect(daysOf(parseLog(JSON.stringify({ a: many })), "a")).toHaveLength(MAX_DAYS);
  });
});

describe("today's plan", () => {
  const morning = list("morning", { days: DAILY.days, time: "07:00" });
  const evening = list("evening", { days: DAILY.days, time: "21:30" });
  const work = list("work", WORK);
  const trip = list("trip");
  const lists = [trip, evening, work, morning];

  it("puts today's routines first by time, then every other list", () => {
    const rows = todayRows(lists, { morning: [TODAY] }, NOW);
    expect(rows.map((row) => row.list.id)).toEqual(["morning", "evening", "trip", "work"]);
    expect(rows.map((row) => row.doneToday)).toEqual([true, false, false, false]);
    expect(todayCount(lists, { morning: [TODAY] }, NOW)).toEqual({ done: 1, due: 2 });
  });

  it("picks the routine whose time came last, else the next one; nothing when all is done", () => {
    expect(routineForNow(lists, {}, at(8))?.id).toBe("morning");
    expect(routineForNow(lists, {}, at(22))?.id).toBe("evening");
    expect(routineForNow(lists, { morning: [TODAY] }, at(14))?.id).toBe("evening");
    expect(routineForNow(lists, {}, at(6))?.id).toBe("morning");
    expect(routineForNow(lists, { morning: [TODAY], evening: [TODAY] }, at(22))).toBeNull();
  });

  it("reads as short rows on the glasses, with the active list marked", () => {
    const rows = todayRows(lists, { morning: [back(1), TODAY], evening: [back(1)] }, NOW);
    expect(todayLabel(rows[0]!, false, "de")).toBe("morning · 07:00 · erledigt · Serie 2");
    expect(todayLabel(rows[1]!, true, "en")).toBe("→ evening · 21:30 · open · streak 1");
    expect(todayLabel(rows[3]!, false, "de")).toBe("work · heute frei");
    const view = todayView(rows, "evening", 1, "de");
    expect(view.header).toBe("Heute · 1/2 · ● live");
    expect(view.body).toHaveLength(4);
    expect(view.body[1]).toBe("● → evening · 21:30 · offen · Serie 1");
    expect(view.footer).toBe("Tippen = starten · Wischen = wählen · 2× = zurück");
    for (const row of view.body) expect(row.length).toBeLessThanOrEqual(56);
  });

  it("the start page counts today's routines", () => {
    const view = startView(morning, startRun(morning, NOW), 1, "de", { done: 1, due: 2, lists: 4, streak: 3 });
    expect(view.body).toEqual(["  Ablauf · morning · 1/2", "● Heute · 1 von 2 erledigt", "  Übersicht · Serie 3"]);
  });

  it("the phone card shows streak, best and the week, and offers to run a list", () => {
    const data = { lists, activeId: "morning", settings: firstRunData("de").settings };
    const html = todayInner(data, { morning: [back(1), TODAY] }, "morning", "de", NOW);
    expect(html).toContain("Heute noch 1 offen.");
    expect(html).toContain("Serie 2");
    expect(html).toContain("läuft auf der Brille");
    expect(html).toContain('class="run-list" data-id="evening"');
    expect(todayInner({ ...data, lists: [trip] }, {}, "trip", "en", NOW)).toContain("No routine yet");
  });
});

describe("routines in the cockpit and the finished run", () => {
  const morning = list("morning", { days: DAILY.days, time: "07:00" }, 3);

  it("the cockpit shows streak, best and this week, and the week strip", () => {
    const stats = routineStats(morning.routine!, [back(2), back(1)], NOW);
    const model = cockpitModel({ list: morning, state: startRun(morning, NOW), now: NOW, locale: "de", stats });
    expect(model.cells.map((cell) => cell.label)).toEqual(["Schritt", "Erledigt", "Serie", "Rekord", "Woche", "Nächste"]);
    expect(model.cells.map((cell) => cell.value).slice(2, 5)).toEqual(["2", "2", "2/3"]);
    expect(model.graphic).toMatchObject({ kind: "ring", week: ["off", "off", "off", "off", "done", "done", "today"] });
    expect(model.headline).toEqual(["3 OFFEN"]);
  });

  it("says HEUTE ERLEDIGT once today is done", () => {
    let state = startRun(morning, NOW);
    for (let i = 0; i < 3; i += 1) state = complete(morning, state, "done", NOW);
    const stats = routineStats(morning.routine!, [back(1), TODAY], NOW);
    expect(cockpitModel({ list: morning, state, now: NOW, locale: "de", stats }).headline).toEqual(["HEUTE ERLEDIGT"]);
    const view = buildView(morning, state, { locale: "de", streak: { n: stats.streak, best: stats.best } }, NOW);
    expect(view.body[0]).toBe("2. Tag in Folge · Rekord 2");
    expect(view.body.length).toBeLessThanOrEqual(4);
  });
});

describe("routines are stored, imported and shared", () => {
  it("a text list with an @ line becomes a routine; an unreadable one warns", () => {
    const read = parseMarkdown("# Morgen\n@ Mo-Fr 06:30\n- Wasser\n- Zähne", "l1", "de");
    expect(read.checklist.routine).toEqual({ days: [1, 2, 3, 4, 5], time: "06:30" });
    expect(read.checklist.steps).toHaveLength(2);
    expect(parseMarkdown("@ irgendwann\n- a", "l1", "de").warnings[0]).toContain("@ irgendwann");
  });

  it("a pack carries the routine both ways", () => {
    const routine: Routine = { days: [1, 3], time: "18:00" };
    const pack = toPack({ ...list("x"), routine });
    expect(parsePack(pack).checklist.routine).toEqual(routine);
  });

  it("storage keeps a routine, drops a broken one, and setRoutine changes only that", () => {
    const raw = JSON.stringify({ lists: [{ ...list("a"), routine: { days: [1] } }, { ...list("b"), routine: { days: "x" } }], activeId: "a" });
    const data = parseData(raw);
    expect(data.lists[0]!.routine).toEqual({ days: [1] });
    expect(data.lists[1]!.routine).toBeUndefined();
    const set = setRoutine(data, "b", { days: [0, 6], time: "09:00" });
    expect(set.lists[1]!.routine).toEqual({ days: [0, 6], time: "09:00" });
    expect(set.lists[0]).toBe(data.lists[0]);
    expect(setRoutine(set, "b", undefined).lists[1]!.routine).toBeUndefined();
    expect(set.lists[1]!.steps).toBe(data.lists[1]!.steps);
  });

  it("a routine's finished or untouched run does not carry over to the next day; one in the middle and a plain list's do", () => {
    const routine = list("r", DAILY, 3);
    const plain = list("p", undefined, 3);
    const now = at(1); // 01:00, three hours after a run started late yesterday
    const yesterday = now - 3 * 60 * 60 * 1000;
    const saved = (l: Checklist) => JSON.stringify({ state: complete(l, startRun(l, yesterday), "done", yesterday), savedAt: yesterday + 1000 });
    expect(restoreRun(saved(routine), routine, now)?.currentId).toBe("r-s2");
    expect(restoreRun(saved(plain), plain, now)?.currentId).toBe("p-s2");
    const untouched = JSON.stringify({ state: startRun(routine, yesterday), savedAt: yesterday + 1000 });
    expect(restoreRun(untouched, routine, now)).toBeNull();
    let done = startRun(routine, yesterday);
    for (let i = 0; i < 3; i += 1) done = complete(routine, done, "done", yesterday);
    expect(restoreRun(JSON.stringify({ state: done, savedAt: yesterday + 1000 }), routine, now)).toBeNull();
    expect(restoreRun(saved(routine), routine, yesterday + 60_000)?.currentId).toBe("r-s2");
  });
});

describe("finished page count", () => {
  it("counts required steps only, so optional ones never read '6 of 4'", () => {
    const l: Checklist = { id: "o", title: "o", steps: [
      { id: "a", text: "a", kind: "normal" }, { id: "b", text: "b", kind: "optional" }, { id: "c", text: "c", kind: "normal" },
    ] };
    let state = startRun(l, NOW);
    for (let i = 0; i < 3; i += 1) state = complete(l, state, "done", NOW);
    expect(buildView(l, state, { locale: "de" }, NOW).body[0]).toBe("2 von 2 erledigt");
  });
});
