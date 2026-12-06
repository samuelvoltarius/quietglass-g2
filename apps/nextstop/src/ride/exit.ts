import type { RideStop } from "../transit/types";
import { metresBetween } from "../transit/types";

/**
 * Where a passenger who just follows a bus gets off: picked by swiping through
 * the stops ahead, or suggested when one of them lies near a saved destination.
 * And the wake-up call one stop before it, said exactly once per ride and stop.
 */

/** A stop this close to a saved destination is the suggested exit. */
export const SUGGEST_METRES = 300;

export interface Place { readonly name: string; readonly lat: number; readonly lon: number }

/** The first stop after `fromIndex` near a saved place, with the place; null when none is. */
export function suggestExit(
  stops: readonly RideStop[], fromIndex: number, places: readonly Place[],
): { readonly index: number; readonly place: Place } | null {
  for (let index = Math.max(1, fromIndex); index < stops.length; index += 1) {
    const stop = stops[index]!.stop;
    const place = places.find((candidate) => metresBetween(stop.lat, stop.lon, candidate.lat, candidate.lon) <= SUGGEST_METRES);
    if (place) return { index, place };
  }
  return null;
}

/** The marked stop moved by one swipe, kept between the next stop and the last. */
export function movePick(current: number, direction: -1 | 1, nextIndex: number, lastIndex: number): number {
  return Math.max(nextIndex, Math.min(lastIndex, current + direction));
}

/**
 * Remembers which wake-up calls were given. `due` answers true once for a key
 * (a ride and its exit stop) while the exit is the next stop, never again.
 */
export class WakeCalls {
  readonly #said = new Set<string>();

  due(key: string, exitIsNext: boolean): boolean {
    if (!exitIsNext || this.#said.has(key)) return false;
    this.#said.add(key);
    return true;
  }
}
