import type { EvenAppBridge } from "@evenrealities/even_hub_sdk";
import { isDayKey } from "./routine";

/**
 * The days each list was run to the end, kept apart from the lists so a damaged log never costs a
 * checklist (and a list can be re-imported without losing its streak, as long as the id stays).
 * Only on the phone, like everything else in FlowList.
 */
export type DoneLog = Readonly<Record<string, readonly string[]>>;

export const LOG_KEY = "quietglass.flowlist.log.v1";
/** About a year of daily use per list; older days are dropped. */
export const MAX_DAYS = 400;

export function parseLog(raw: string): DoneLog {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, string[]> = {};
    for (const [id, days] of Object.entries(value as Record<string, unknown>)) {
      if (!Array.isArray(days)) continue;
      const clean = [...new Set(days.filter(isDayKey))].sort().slice(-MAX_DAYS);
      if (clean.length > 0) out[id] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

export function daysOf(log: DoneLog, listId: string): readonly string[] {
  return log[listId] ?? [];
}

export function isDoneOn(log: DoneLog, listId: string, day: string): boolean {
  return daysOf(log, listId).includes(day);
}

/** Records `day` for the list; the same day twice changes nothing (returns the same object). */
export function markDone(log: DoneLog, listId: string, day: string): DoneLog {
  const days = daysOf(log, listId);
  if (days.includes(day)) return log;
  return { ...log, [listId]: [...days, day].sort().slice(-MAX_DAYS) };
}

/** Forgets the lists that no longer exist. */
export function pruneLog(log: DoneLog, listIds: readonly string[]): DoneLog {
  const keep = new Set(listIds);
  const entries = Object.entries(log).filter(([id]) => keep.has(id));
  return entries.length === Object.keys(log).length ? log : Object.fromEntries(entries);
}

export async function loadLog(bridge: EvenAppBridge): Promise<DoneLog> {
  return parseLog((await bridge.getLocalStorage(LOG_KEY).catch(() => "")) ?? "");
}

export async function saveLog(bridge: EvenAppBridge, log: DoneLog): Promise<void> {
  await bridge.setLocalStorage(LOG_KEY, JSON.stringify(log));
}
