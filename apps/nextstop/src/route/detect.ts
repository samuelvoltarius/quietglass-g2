import type { Journey, TransitLeg } from "./journey";
import { departureOf } from "./journey";
import { nearestOnSegment } from "../map/camera";
import { metresBetween } from "../transit/types";
import type { LatLon } from "./walk";

/**
 * Which of the connections on screen the passenger has got on, told from the
 * phone's GPS alone: moving faster than walking for half a minute, every fix
 * close to the line of one connection's vehicle, in its direction, at a time
 * that vehicle runs. Two connections that fit equally (two lines sharing a
 * road) are not guessed between: then nothing is taken.
 */

export interface TrackFix {
  /** Milliseconds (Date.now()). */
  readonly t: number;
  readonly lat: number;
  readonly lon: number;
}

/** Faster than this is not on foot. */
export const RIDE_KMH = 15;
/** For at least this long. */
export const RIDE_SECONDS = 30;
/** The fixes looked at: the last this many seconds. */
const WINDOW_SECONDS = 60;
/** Every fix this close to the line through the vehicle's stops (straight lines cut corners). */
export const NEAR_LINE_M = 200;
/** A vehicle counts from a minute before its departure to two after its arrival. */
const EARLY_MS = 60_000;
const LATE_MS = 120_000;

/** The fixes of the last minute, when they show a ride: long enough, and fast enough. */
export function ridingFixes(track: readonly TrackFix[], nowMs: number): TrackFix[] | null {
  const recent = track.filter((fix) => fix.t >= nowMs - WINDOW_SECONDS * 1000 && fix.t <= nowMs);
  if (recent.length < 3) return null;
  const first = recent[0]!; const last = recent[recent.length - 1]!;
  const seconds = (last.t - first.t) / 1000;
  if (seconds < RIDE_SECONDS) return null;
  let metres = 0;
  for (let i = 1; i < recent.length; i += 1) metres += metresBetween(recent[i - 1]!.lat, recent[i - 1]!.lon, recent[i]!.lat, recent[i]!.lon);
  // The straight distance too: GPS jitter while standing adds up along the path, not across it.
  const straight = metresBetween(first.lat, first.lon, last.lat, last.lon);
  const kmh = (Math.min(metres, straight * 1.5) / seconds) * 3.6;
  return kmh >= RIDE_KMH ? recent : null;
}

/** How far along the line a point lies (metres from its start, measured on the line), and how far off it. */
export function alongLine(line: readonly LatLon[], at: LatLon): { readonly along: number; readonly off: number } {
  let best = { along: 0, off: Number.POSITIVE_INFINITY };
  let walked = 0;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1]!; const b = line[i]!;
    const near = nearestOnSegment(a, b, at);
    if (near.off < best.off) best = { along: walked + metresBetween(a.lat, a.lon, near.point.lat, near.point.lon), off: near.off };
    walked += metresBetween(a.lat, a.lon, b.lat, b.lon);
  }
  return best;
}

/** The vehicle of a connection running at `nowMs`, if any (the first one that is). */
function runningLeg(journey: Journey, nowMs: number): TransitLeg | undefined {
  return journey.legs.find((leg): leg is TransitLeg => {
    if (leg.kind !== "transit" || leg.stops.length < 2) return false;
    const end = leg.stops[leg.stops.length - 1]!.expected.getTime();
    return departureOf(leg).getTime() - EARLY_MS <= nowMs && nowMs <= end + LATE_MS;
  });
}

/** Whether the fixes lie along the leg's line, all of them, and move in its direction. */
export function fixesFollow(leg: TransitLeg, fixes: readonly TrackFix[]): boolean {
  const line = leg.stops.map((stop) => ({ lat: stop.stop.lat, lon: stop.stop.lon }));
  const placed = fixes.map((fix) => alongLine(line, fix));
  if (placed.some((place) => place.off > NEAR_LINE_M)) return false;
  return placed[placed.length - 1]!.along - placed[0]!.along > 50;
}

export type Detection =
  | { readonly kind: "found"; readonly index: number; readonly leg: TransitLeg }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "none" };

/**
 * The one connection the passenger is riding. Connections that share the same
 * vehicle count as one (the first of them is taken); `skip` names vehicles the
 * passenger has already said were wrong.
 */
export function detectJourney(
  journeys: readonly Journey[], track: readonly TrackFix[], nowMs: number, skip: ReadonlySet<string> = new Set(),
): Detection {
  const fixes = ridingFixes(track, nowMs);
  if (!fixes) return { kind: "none" };
  const found = new Map<string, { index: number; leg: TransitLeg }>();
  journeys.forEach((journey, index) => {
    const leg = runningLeg(journey, nowMs);
    if (!leg || skip.has(vehicleKey(leg)) || !fixesFollow(leg, fixes)) return;
    const key = vehicleKey(leg);
    if (!found.has(key)) found.set(key, { index, leg });
  });
  if (found.size === 1) {
    const [only] = [...found.values()];
    return { kind: "found", index: only!.index, leg: only!.leg };
  }
  return found.size > 1 ? { kind: "ambiguous" } : { kind: "none" };
}

/** The key a vehicle is remembered by (for "that was wrong"). */
export const vehicleKey = (leg: TransitLeg): string => leg.tripId || `${leg.line}@${departureOf(leg).getTime()}`;
