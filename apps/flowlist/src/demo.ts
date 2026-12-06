import type { EvenAppBridge } from "@evenrealities/even_hub_sdk";
import type { DoneLog } from "./routine/log";
import { addDays, dayKey, isDue, type Routine } from "./routine/routine";

/**
 * The simulator showcase (`?demo=1`): the example lists with a made-up history, so the streaks and
 * the week strip have something to show. Nothing is read from or written to the phone's storage.
 * Synthetic data only - this is what the store screenshots are taken from.
 */

export function isDemo(): boolean {
  try {
    return typeof location !== "undefined" && new URLSearchParams(location.search).get("demo") === "1";
  } catch {
    return false;
  }
}

const DAILY: Routine = { days: [0, 1, 2, 3, 4, 5, 6] };
const WORKDAYS: Routine = { days: [1, 2, 3, 4, 5] };

/** `count` due days back from yesterday, leaving out the ones in `gaps` (days ago). */
function history(routine: Routine, today: string, count: number, gaps: readonly number[] = []): string[] {
  const out: string[] = [];
  for (let ago = 1; out.length < count && ago < 400; ago += 1) {
    const day = addDays(today, -ago);
    if (!isDue(routine, day) || gaps.includes(ago)) continue;
    out.push(day);
  }
  return out.sort();
}

/** Morning routine done today and twelve days before it, evening on a five-day run, leaving the house on workdays. */
export function demoLog(now: number): DoneLog {
  const today = dayKey(now);
  return {
    "sample-morning": [...history(DAILY, today, 20, [13]), today],
    "sample-evening": history(DAILY, today, 9, [6]),
    "sample-home": history(WORKDAYS, today, 8),
  };
}

/** The bridge with storage that starts empty and forgets everything: the showcase never touches real data. */
export function demoBridge(bridge: EvenAppBridge): EvenAppBridge {
  const memory = new Map<string, string>();
  return new Proxy(bridge, {
    get(target, property, receiver) {
      if (property === "getLocalStorage") return async (key: string) => memory.get(key) ?? "";
      if (property === "setLocalStorage") return async (key: string, value: string) => { memory.set(key, value); return true; };
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}
