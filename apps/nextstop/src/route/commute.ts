import type { Locale } from "../i18n";
import { t } from "../messages";
import { metresBetween } from "../transit/types";
import { clock, departureOf, firstTransit, type Journey } from "./journey";
import { NO_PLACE, type Place, type Places } from "./places";

/**
 * The commute: the one trip somebody makes every day. With a "home" and a
 * "work" favourite, the start page of the glasses shows the next connection to
 * the one you are not at - "→ Home · leave in 6 min · Bus 3" - and a tap opens
 * its connections. No new screen, no setup beyond two favourites.
 *
 * Which favourite is home and which is work is either marked on the phone, or
 * read from the names the app itself suggests ("Heim", "Arbeit", "Home", "Work").
 */

export type CommuteRole = "home" | "work";

export interface CommutePair {
  readonly home: Place | null;
  readonly work: Place | null;
}

const HOME_NAMES = /^(heim|home|zuhause|zu hause|daheim|wohnung)$/i;
const WORK_NAMES = /^(arbeit|work|büro|buero|office|job|firma|uni|schule|school)$/i;

/** Within this distance of one end, the commute goes to the other end. */
export const AT_PLACE_METRES = 500;
/** Away from both ends: before this hour the commute goes to work, from it on home. */
export const HOME_FROM_HOUR = 12;

/** Explicit marks win; otherwise the names decide. A place is never both. */
export function commutePair(places: Places): CommutePair {
  const byId = (id: string | undefined): Place | null =>
    id ? places.favorites.find((place) => place.id === id) ?? null : null;
  const home = byId(places.home) ?? (places.home ? null : places.favorites.find((place) => HOME_NAMES.test(place.name.trim())) ?? null);
  const markedWork = byId(places.work);
  const work = markedWork ?? (places.work ? null : places.favorites.find((place) =>
    WORK_NAMES.test(place.name.trim()) && place.id !== home?.id) ?? null);
  return { home, work: work && work.id === home?.id ? null : work };
}

/**
 * The phone's "Home"/"Work" button on a favourite: marks it (one place per
 * role), or - when it already plays that role, marked or guessed from its name -
 * takes the role away for good (no guessing afterwards).
 */
export function toggleRole(places: Places, id: string, role: CommuteRole): Places {
  if (!places.favorites.some((place) => place.id === id)) return places;
  const other: CommuteRole = role === "home" ? "work" : "home";
  const pair = commutePair(places);
  const { home: _home, work: _work, ...rest } = places;
  const roles: Record<CommuteRole, string> = {
    home: places.home ?? pair.home?.id ?? NO_PLACE,
    work: places.work ?? pair.work?.id ?? NO_PLACE,
  };
  if (pair[role]?.id === id) {
    roles[role] = NO_PLACE;
  } else {
    roles[role] = id;
    if (roles[other] === id) roles[other] = NO_PLACE;
  }
  return { ...rest, home: roles.home, work: roles.work };
}

/** The role a favourite plays in the commute, if any (for the phone page). */
export function roleOf(places: Places, id: string): CommuteRole | null {
  const pair = commutePair(places);
  if (pair.home?.id === id) return "home";
  if (pair.work?.id === id) return "work";
  return null;
}

/**
 * Where the commute goes right now:
 *  - at (≤ 500 m) one end → the other end;
 *  - elsewhere → work in the morning, home from noon on;
 *  - only one end saved → that one, unless you are already there.
 */
export function commuteTarget(
  pair: CommutePair, position: { lat: number; lon: number } | null, now: Date,
): { place: Place; role: CommuteRole } | null {
  const near = (place: Place | null): boolean => place !== null && position !== null
    && metresBetween(position.lat, position.lon, place.lat, place.lon) <= AT_PLACE_METRES;
  const { home, work } = pair;
  if (home && work) {
    if (near(home)) return { place: work, role: "work" };
    if (near(work)) return { place: home, role: "home" };
    return now.getHours() < HOME_FROM_HOUR ? { place: work, role: "work" } : { place: home, role: "home" };
  }
  const only = home ? { place: home, role: "home" as const } : work ? { place: work, role: "work" as const } : null;
  if (!only || near(only.place)) return null;
  return only;
}

/** The first connection one can still catch: its start (the walk included) not yet past. */
export function nextJourney(journeys: readonly Journey[], now: Date): Journey | null {
  return journeys.find((journey) => journey.start.getTime() >= now.getTime() - 30_000) ?? null;
}

export type CommuteStatus = "loading" | "ready" | "error";

/**
 * The start-page row, after the arrow and the name:
 *   `→ Heim · los in 6 min · Bus 3 · an 17:42`
 *   `→ Heim · jetzt los · Bus 3 · an 17:42`
 *   `→ Heim · sucht …` / `→ Heim · keine Verbindung`
 */
export function commuteText(
  place: Place, status: CommuteStatus, journeys: readonly Journey[], now: Date, locale: Locale, width = COMMUTE_WIDTH,
): string {
  const head = `→ ${place.name}`;
  if (status === "loading") return `${head} · ${t(locale, "s.commuteLoading")}`;
  const next = status === "ready" ? nextJourney(journeys, now) : null;
  if (!next) return `${head} · ${t(locale, status === "error" ? "s.commuteOffline" : "s.commuteNone")}`;
  const minutes = Math.round((next.start.getTime() - now.getTime()) / 60000);
  const leave = minutes <= 0 ? t(locale, "s.commuteNow") : t(locale, "s.commuteIn", { minutes });
  const transit = firstTransit(next);
  // Too long for the row: the arrival goes first, then the line - the time to leave always stays.
  const parts = [head, leave, ...(transit ? [transit.line] : []), t(locale, "r.arrive", { time: clock(next.end) })];
  while (parts.length > 2 && parts.join(" · ").length > width) parts.splice(parts.length - 1, 1);
  return parts.join(" · ");
}

/** Room for the text on a start-page row: 46 characters less the cursor and the indent. */
export const COMMUTE_WIDTH = 42;

/** The boarding time of the next connection, for the phone card: "Bus 3 ab 17:21". */
export function commuteBoarding(journeys: readonly Journey[], now: Date): { line: string; at: string } | null {
  const next = nextJourney(journeys, now);
  const transit = next ? firstTransit(next) : undefined;
  return transit ? { line: transit.line, at: clock(departureOf(transit)) } : null;
}

/** When the cached connections must be asked for again. */
export const COMMUTE_REFRESH_MS = 90_000;
/** Never more often than this (Transitous asks clients to be frugal). */
export const COMMUTE_MIN_GAP_MS = 60_000;
/** After a failure: wait this long before the next try. */
export const COMMUTE_RETRY_MS = 120_000;
/** A move this far makes the cached connections stale. */
export const COMMUTE_MOVED_METRES = 250;

export interface CommuteCache {
  readonly targetId: string;
  readonly status: CommuteStatus;
  readonly journeys: readonly Journey[];
  readonly askedAt: number;
  readonly from: { readonly lat: number; readonly lon: number };
}

/** Whether to ask the planner again, given the cache, the wanted target and where we are. */
export function commuteDue(
  cache: CommuteCache | null, targetId: string, position: { lat: number; lon: number }, nowMs: number, now: Date,
): boolean {
  if (!cache || cache.targetId !== targetId) return true;
  const age = nowMs - cache.askedAt;
  if (cache.status === "loading") return age > 30_000;
  if (age < COMMUTE_MIN_GAP_MS) return false;
  if (cache.status === "error") return age >= COMMUTE_RETRY_MS;
  if (age >= COMMUTE_REFRESH_MS) return true;
  if (metresBetween(cache.from.lat, cache.from.lon, position.lat, position.lon) >= COMMUTE_MOVED_METRES) return true;
  return nextJourney(cache.journeys, now) === null;
}
