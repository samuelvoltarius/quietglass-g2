/**
 * Keeps the phone's GPS honest during a trip.
 *
 * `startAppLocationUpdates` is one request: when it fails, times out or the
 * stream goes quiet (permission still open on the phone, host stopped pushing)
 * nothing says so, and the position on the map simply stops. So the tick asks
 * this watch: after a short silence the current location is asked for once, after
 * a long one the updates are started again. A bus at a red light is silent too,
 * so a silence alone never counts as a failure on screen.
 */

/** Silent this long: ask for the current location. */
export const POLL_AFTER_MS = 15_000;
/** Silent this long: start the updates again. */
export const RESTART_AFTER_MS = 60_000;

export type GpsAction = "poll" | "restart" | null;

export interface GpsWatch {
  /** A position arrived. */
  fix(nowMs: number): void;
  /** The updates were asked for; `ok` false tries again after POLL_AFTER_MS instead of RESTART_AFTER_MS. */
  started(nowMs: number, ok: boolean): void;
  /** What to do now; `wanted` false (nothing depends on the position) is always nothing. */
  due(nowMs: number, wanted: boolean): GpsAction;
}

export function createGpsWatch(startMs: number): GpsWatch {
  let lastFix = Number.NEGATIVE_INFINITY;
  let lastStart = startMs;
  let lastPoll = Number.NEGATIVE_INFINITY;
  return {
    fix: (nowMs) => { lastFix = nowMs; },
    started: (nowMs, ok) => { lastStart = ok ? nowMs : nowMs - RESTART_AFTER_MS + POLL_AFTER_MS; },
    due: (nowMs, wanted) => {
      if (!wanted) return null;
      const quiet = Math.max(lastFix, lastStart);
      if (nowMs - quiet >= RESTART_AFTER_MS) { lastStart = nowMs; return "restart"; }
      if (nowMs - Math.max(quiet, lastPoll) >= POLL_AFTER_MS) { lastPoll = nowMs; return "poll"; }
      return null;
    },
  };
}
