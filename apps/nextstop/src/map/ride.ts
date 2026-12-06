import type { LatLon } from "../route/walk";
import type { Position } from "../ride/tracker";
import type { RideStop } from "../transit/types";
import { metresBetween } from "../transit/types";
import { courseAhead, locate, nearestOnSegment, settleView, spanFor, type MapView, type RedrawRules, type Settled } from "./camera";

/**
 * The map of a bus ride, without drawing: the line the bus runs along, where
 * on it the passenger is, and the view of the picture.
 *
 * The line is the backend's shape when the stops lie along it, otherwise
 * straight lines between the stops. Either way each stop is a point of the
 * path, so "the stretch to the next stop" is a slice of it. A route that loops
 * or runs back along itself is therefore only ever searched around the next
 * stop, never as a whole.
 *
 * The position is GPS when there is a fresh fix near the line, otherwise where
 * the timetable says the bus should be (flagged as an estimate, and drawn so).
 * Everything here is pure except the small memory in {@link createRideMapper}.
 */

/** Width of the picture in metres, in steps. A bus needs much more than a walker. */
export const RIDE_SPANS_M: readonly number[] = [400, 600, 900, 1300, 2000, 3000, 5000, 8000];
/** Heading: the path this far ahead; a bus turns at corners, not at every kink of the line. */
const LOOK_AHEAD_M = 150;
/** A stop further than this from the shape: the shape does not belong to this ride. */
const MAX_STOP_OFF_M = 400;
/** A pass this close counts as reaching the stop; the search stops once the line leaves again. */
const CLOSE_M = 60;
/** Further from the line than this, a fix does not show where the bus is (not on board, or wrong trip). */
const OFF_SHAPE_M = 250;
/** The same with straight lines between stops, which cut every corner of the real road. */
const OFF_STRAIGHT_M = 600;
/** Closer than this a fix is put on the line: GPS jitter, not a bus beside the road. */
const SNAP_M = 50;
/** A fix vaguer than this says nothing about the place on the line. */
const MAX_ACCURACY_M = 150;
/** Less line than this is not worth a map. */
const MIN_PATH_M = 50;

/** Noticeable on a map of a bus: 12 pixels, and not more often than every 5 s. */
export const RIDE_RULES: RedrawRules = { moveM: (spanM) => Math.max(30, spanM / 24), turnDeg: 15, minMs: 5_000 };

export interface RidePath {
  readonly points: readonly LatLon[];
  /** For each stop of the ride: its index in `points`, strictly rising. */
  readonly stopAt: readonly number[];
  /** True: the backend's real line. False: straight lines between the stops. */
  readonly exact: boolean;
}

const usable = (point: LatLon): boolean => Number.isFinite(point.lat) && Number.isFinite(point.lon)
  && Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180 && !(point.lat === 0 && point.lon === 0);

/** Lays the stops, in their order, onto the shape; null when they do not fit it. */
function threadStops(places: readonly LatLon[], line: readonly LatLon[]): RidePath | null {
  const points: LatLon[] = [];
  const stopAt: number[] = [];
  let from = 0;
  for (const place of places) {
    let best: { index: number; off: number; point: LatLon } | null = null;
    for (let i = from; i < line.length - 1; i += 1) {
      const near = nearestOnSegment(line[i]!, line[i + 1]!, place);
      if (best === null || near.off < best.off) best = { index: i, off: near.off, point: near.point };
      else if (best.off <= CLOSE_M && near.off > best.off + CLOSE_M) break;
    }
    if (best === null || best.off > MAX_STOP_OFF_M) return null;
    if (stopAt.length > 0) points.push(...line.slice(from + 1, best.index + 1));
    points.push(best.point);
    stopAt.push(points.length - 1);
    from = best.index;
  }
  return { points, stopAt, exact: true };
}

/** The path of a ride; null when there is too little to draw (then the ride keeps its ring). */
export function ridePath(stops: readonly RideStop[], shape?: readonly (readonly [number, number])[]): RidePath | null {
  const places = stops.map((entry) => ({ lat: entry.stop.lat, lon: entry.stop.lon }));
  if (places.length < 2 || !places.every(usable)) return null;
  const length = places.slice(1).reduce((sum, place, index) => sum + metresBetween(places[index]!.lat, places[index]!.lon, place.lat, place.lon), 0);
  if (length < MIN_PATH_M) return null;
  const line = (shape ?? []).map(([lat, lon]) => ({ lat, lon })).filter(usable);
  const threaded = line.length >= 2 ? threadStops(places, line) : null;
  return threaded ?? { points: places, stopAt: places.map((_, index) => index), exact: false };
}

const clampStop = (path: RidePath, index: number): number => Math.max(0, Math.min(path.stopAt.length - 1, index));

/** Where `at` falls on the line, searched only from two stops before the next one (a bus behind its timetable) to the stop after it. */
function placeOnPath(path: RidePath, nextIndex: number, at: LatLon): { readonly index: number; readonly point: LatLon; readonly off: number } {
  const next = clampStop(path, nextIndex);
  const from = path.stopAt[Math.max(0, next - 2)]!;
  const to = path.stopAt[Math.min(path.stopAt.length - 1, next + 1)]!;
  const near = locate(path.points.slice(from, to + 1), at);
  return near ? { index: from + near.index, point: near.point, off: near.off } : { index: from, point: path.points[from]!, off: 0 };
}

/** The point `fraction` (0..1) of the way along a piece of path. */
function pointAlong(points: readonly LatLon[], fraction: number): LatLon {
  const lengths = points.slice(1).map((point, index) => metresBetween(points[index]!.lat, points[index]!.lon, point.lat, point.lon));
  let left = lengths.reduce((sum, length) => sum + length, 0) * fraction;
  for (const [index, length] of lengths.entries()) {
    if (left <= length && length > 0) {
      const a = points[index]!; const b = points[index + 1]!;
      return { lat: a.lat + ((b.lat - a.lat) * left) / length, lon: a.lon + ((b.lon - a.lon) * left) / length };
    }
    left -= length;
  }
  return points[points.length - 1]!;
}

export interface RideCourse {
  /** Where the arrow goes. */
  readonly at: LatLon;
  /** The stop ahead of it, in `stops`. */
  readonly nextIndex: number;
  /** True: from the timetable, not measured. */
  readonly estimated: boolean;
}

/**
 * Where the bus is. `nextIndex` is the tracker's answer; a fix on the line
 * corrects it, because only the line can tell a stop still ahead from one just
 * passed. Without a usable fix the place between the two stops follows the clock.
 */
export function rideCourse(
  path: RidePath, stops: readonly RideStop[], nextIndex: number, now: Date, fix: Position | null,
): RideCourse {
  const next = clampStop(path, nextIndex);
  if (fix && (fix.accuracy === undefined || fix.accuracy <= MAX_ACCURACY_M)) {
    const on = placeOnPath(path, next, fix);
    if (on.off <= (path.exact ? OFF_SHAPE_M : OFF_STRAIGHT_M)) {
      const ahead = path.stopAt.findIndex((index) => index > on.index);
      return {
        at: path.exact && on.off <= SNAP_M ? on.point : { lat: fix.lat, lon: fix.lon },
        nextIndex: ahead < 0 ? path.stopAt.length - 1 : ahead,
        estimated: false,
      };
    }
  }
  const before = stops[next - 1];
  const after = stops[next];
  if (next === 0 || !before || !after) return { at: path.points[path.stopAt[next]!]!, nextIndex: next, estimated: true };
  const span = after.expected.getTime() - before.expected.getTime();
  const fraction = span > 0 ? Math.max(0, Math.min(1, (now.getTime() - before.expected.getTime()) / span)) : 1;
  return { at: pointAlong(path.points.slice(path.stopAt[next - 1]!, path.stopAt[next]! + 1), fraction), nextIndex: next, estimated: true };
}

/** The line split at the passenger: what lies behind, and what is still ahead. */
export function splitRide(path: RidePath, nextIndex: number, at: LatLon): { readonly behind: LatLon[]; readonly ahead: LatLon[] } {
  const on = placeOnPath(path, nextIndex, at);
  return {
    behind: [...path.points.slice(0, on.index + 1), on.point],
    ahead: [on.point, ...path.points.slice(on.index + 1)],
  };
}

/** The view: turned to the direction of the line, at the scale where the next stop fits. */
export function rideCamera(path: RidePath, nextIndex: number, at: LatLon): MapView {
  const next = clampStop(path, nextIndex);
  const on = placeOnPath(path, next, at);
  const { ahead } = splitRide(path, next, at);
  const bearing = courseAhead(ahead, LOOK_AHEAD_M);
  const stretch = [on.point, ...path.points.slice(on.index + 1, path.stopAt[next]! + 1), path.points[path.stopAt[next]!]!];
  return { user: at, bearing, spanM: spanFor(bearing, at, stretch, RIDE_SPANS_M) };
}

export interface RideMapInput {
  readonly view: MapView;
  readonly path: RidePath;
  readonly nextIndex: number;
  readonly estimated: boolean;
  /** Names the path in the picture key. */
  readonly routeKey: string;
}

/** What the ride page needs: the map, and the course's answers for the words beside it. */
export interface RideMapFrame {
  readonly map: RideMapInput;
  readonly nextIndex: number;
  readonly estimated: boolean;
}

export interface RideMapRequest {
  /** Names the ride: another key is another line and another map. */
  readonly key: string;
  readonly stops: readonly RideStop[];
  readonly shape?: readonly (readonly [number, number])[] | undefined;
  readonly nextIndex: number;
  readonly now: Date;
  /** A fresh GPS fix, or null. */
  readonly fix: Position | null;
  readonly nowMs: number;
}

/**
 * Remembers the path of the ride and the view on the glasses: the times of a
 * ride change with every refresh, its line does not, and the view moves on only
 * by {@link RIDE_RULES}. Until then the same view gives the same pixels, and no
 * tile is sent. A new next stop is drawn at once, in the view that is there.
 */
export function createRideMapper(): (request: RideMapRequest) => RideMapFrame | null {
  let known: { readonly key: string; readonly path: RidePath | null } | null = null;
  let settled: Settled | null = null;
  return (request) => {
    const key = `${request.key}:${request.stops.length}:${request.shape?.length ?? 0}`;
    if (known?.key !== key) {
      known = { key, path: ridePath(request.stops, request.shape) };
      settled = null;
    }
    const { path } = known;
    if (!path) return null;
    const course = rideCourse(path, request.stops, request.nextIndex, request.now, request.fix);
    settled = settleView(settled, rideCamera(path, course.nextIndex, course.at), request.nowMs, RIDE_RULES);
    return {
      map: { view: settled.view, path, nextIndex: course.nextIndex, estimated: course.estimated, routeKey: key },
      nextIndex: course.nextIndex,
      estimated: course.estimated,
    };
  };
}
