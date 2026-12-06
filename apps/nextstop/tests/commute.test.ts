import { describe, expect, it } from "vitest";
import recorded from "../src/demo/plan-salzburg.json";
import { demoJourneys } from "../src/demo/demo";
import {
  COMMUTE_MIN_GAP_MS, COMMUTE_REFRESH_MS, COMMUTE_RETRY_MS, COMMUTE_WIDTH, commuteDue, commutePair, commuteTarget,
  commuteText, nextJourney, roleOf, toggleRole, type CommuteCache,
} from "../src/route/commute";
import { EMPTY_PLACES, NO_PLACE, parsePlaces, removeFavorite, serializePlaces, type Places } from "../src/route/places";
import { startRows, startView } from "../src/start";
import { favoritesHtml } from "../src/ui/places-ui";

const HOME = { id: "h", name: "Heim", lat: 47.796, lon: 13.016 };
const WORK = { id: "w", name: "Arbeit", lat: 47.8058, lon: 13.0427 };
const GYM = { id: "g", name: "Fitness", lat: 47.82, lon: 13.06 };
const PLACES: Places = { favorites: [HOME, WORK, GYM], now: null };
const AT_HOME = { lat: 47.7962, lon: 13.0163 };
const AT_WORK = { lat: 47.8059, lon: 13.0425 };
const ELSEWHERE = { lat: 47.83, lon: 13.1 };
const MORNING = new Date(2026, 11, 7, 7, 40);
const EVENING = new Date(2026, 11, 7, 17, 10);

describe("commute: which favourite is home, which is work", () => {
  it("guesses from the names the app suggests, in German and English", () => {
    expect(commutePair(PLACES)).toEqual({ home: HOME, work: WORK });
    const english: Places = { favorites: [{ ...WORK, name: "Work" }, { ...HOME, name: "home" }], now: null };
    expect(commutePair(english).home?.id).toBe("h");
    expect(commutePair(english).work?.id).toBe("w");
    expect(commutePair({ favorites: [GYM], now: null })).toEqual({ home: null, work: null });
  });

  it("marks on the phone win over the names, and one place is never both", () => {
    let places = toggleRole(PLACES, "g", "work");
    expect(commutePair(places)).toEqual({ home: HOME, work: GYM });
    expect(roleOf(places, "w")).toBeNull();
    places = toggleRole(places, "g", "home");
    expect(commutePair(places).home?.id).toBe("g");
    expect(commutePair(places).work).toBeNull();
  });

  it("a second press on a role takes it away for good, also from a guessed one", () => {
    const off = toggleRole(PLACES, "h", "home");
    expect(off.home).toBe(NO_PLACE);
    expect(commutePair(off).home).toBeNull();
    expect(commutePair(off).work?.id).toBe("w");
  });

  it("roles survive storage, unknown ids are dropped, removing a place frees its role", () => {
    const marked = toggleRole(PLACES, "g", "work");
    const back = parsePlaces(serializePlaces(marked));
    expect(back.work).toBe("g");
    expect(parsePlaces(JSON.stringify({ favorites: [HOME], home: "zzz" })).home).toBeUndefined();
    expect(parsePlaces(serializePlaces(EMPTY_PLACES))).toEqual(EMPTY_PLACES);
    const removed = removeFavorite(marked, "g");
    expect(removed.work).toBeUndefined();
    expect(commutePair(removed).work?.id).toBe("w");
  });

  it("the phone shows Home/Work on each favourite, pressed for the one that plays the role", () => {
    const html = favoritesHtml(PLACES, "de");
    expect(html).toMatch(/data-act="home" data-id="h"\s+aria-pressed="true"/);
    expect(html).toMatch(/data-act="work" data-id="h"\s+aria-pressed="false"/);
    expect(html).toMatch(/data-act="work" data-id="w"\s+aria-pressed="true"/);
    expect(favoritesHtml(PLACES, "en")).toContain(">Work</button>");
  });
});

describe("commute: where it goes right now", () => {
  const pair = commutePair(PLACES);
  it("at home → work, at work → home, whatever the time", () => {
    expect(commuteTarget(pair, AT_HOME, EVENING)?.role).toBe("work");
    expect(commuteTarget(pair, AT_WORK, MORNING)?.role).toBe("home");
  });
  it("elsewhere: work in the morning, home from noon on; no position counts as elsewhere", () => {
    expect(commuteTarget(pair, ELSEWHERE, MORNING)?.place.name).toBe("Arbeit");
    expect(commuteTarget(pair, ELSEWHERE, EVENING)?.place.name).toBe("Heim");
    expect(commuteTarget(pair, null, new Date(2026, 11, 7, 12, 0))?.role).toBe("home");
  });
  it("only one end saved: that one, but not while you are there", () => {
    const onlyHome = commutePair({ favorites: [HOME], now: null });
    expect(commuteTarget(onlyHome, ELSEWHERE, MORNING)?.role).toBe("home");
    expect(commuteTarget(onlyHome, AT_HOME, MORNING)).toBeNull();
    expect(commuteTarget(commutePair(EMPTY_PLACES), ELSEWHERE, MORNING)).toBeNull();
  });
});

describe("commute: the start-page row", () => {
  const now = new Date("2026-10-13T12:00:00Z");
  const journeys = demoJourneys(recorded, now, HOME, "de");

  it("leave time, first vehicle and arrival; it fits the row in both languages", () => {
    const first = nextJourney(journeys, now)!;
    const minutes = Math.round((first.start.getTime() - now.getTime()) / 60000);
    const de = commuteText(HOME, "ready", journeys, now, "de");
    expect(de).toMatch(new RegExp(`^→ Heim · los in ${minutes} min · `));
    expect(de.length).toBeLessThanOrEqual(COMMUTE_WIDTH);
    const en = commuteText({ ...HOME, name: "Home" }, "ready", journeys, now, "en");
    expect(en).toMatch(/^→ Home · leave in \d+ min · /);
    expect(en.length).toBeLessThanOrEqual(COMMUTE_WIDTH);
  });

  it("a long name drops the arrival, then the line - never the time to leave", () => {
    const long = { ...HOME, name: "Großmutters Gartenhaus" };
    const text = commuteText(long, "ready", journeys, now, "de");
    expect(text).toMatch(/^→ Großmutters Gartenhaus · los in \d+ min/);
    expect(text).not.toContain(" an ");
  });

  it("past connections are skipped; once due it says leave now", () => {
    const first = journeys[0]!;
    expect(commuteText(HOME, "ready", journeys, new Date(first.start.getTime() + 10_000), "de")).toContain("jetzt los");
    const late = new Date(journeys[journeys.length - 1]!.start.getTime() + 120_000);
    expect(nextJourney(journeys, late)).toBeNull();
    expect(commuteText(HOME, "ready", journeys, late, "de")).toBe("→ Heim · keine Verbindung");
  });

  it("loading and offline say so", () => {
    expect(commuteText(HOME, "loading", [], now, "de")).toBe("→ Heim · sucht …");
    expect(commuteText(HOME, "error", [], now, "en")).toBe("→ Heim · offline");
  });

  it("the start page has the commute as an indented sub-entry under the goals", () => {
    expect(startRows(true)).toEqual(["board", "voice", "goals", "commute"]);
    const view = startView(3, { locale: "de", word: "live", stopName: null, commute: "→ Heim · los in 6 min · Bus 3" });
    expect(view.body[3]).toBe("●   → Heim · los in 6 min · Bus 3");
    expect(startView(0, { locale: "de", word: "live", stopName: null, commute: null }).body).toHaveLength(3);
  });
});

describe("commute: frugal asking", () => {
  const from = { lat: 47.81, lon: 13.05 };
  const now = new Date("2026-10-13T12:00:00Z");
  const journeys = demoJourneys(recorded, now, HOME, "de");
  const t0 = now.getTime();
  const cache = (over: Partial<CommuteCache> = {}): CommuteCache => ({
    targetId: "h", status: "ready", journeys, askedAt: t0, from, ...over,
  });

  it("asks when there is nothing yet or the target changed", () => {
    expect(commuteDue(null, "h", from, t0, now)).toBe(true);
    expect(commuteDue(cache(), "w", from, t0 + 1000, now)).toBe(true);
  });
  it("never more often than once a minute, even after a long walk", () => {
    expect(commuteDue(cache(), "h", { lat: 47.9, lon: 13.2 }, t0 + COMMUTE_MIN_GAP_MS - 1, now)).toBe(false);
    expect(commuteDue(cache(), "h", { lat: 47.9, lon: 13.2 }, t0 + COMMUTE_MIN_GAP_MS, now)).toBe(true);
  });
  it("refreshes after 90 s, after a failure only after 2 min", () => {
    expect(commuteDue(cache(), "h", from, t0 + COMMUTE_REFRESH_MS - 1, now)).toBe(false);
    expect(commuteDue(cache(), "h", from, t0 + COMMUTE_REFRESH_MS, now)).toBe(true);
    expect(commuteDue(cache({ status: "error", journeys: [] }), "h", from, t0 + COMMUTE_REFRESH_MS, now)).toBe(false);
    expect(commuteDue(cache({ status: "error", journeys: [] }), "h", from, t0 + COMMUTE_RETRY_MS, now)).toBe(true);
  });
  it("a request still running is not doubled", () => {
    expect(commuteDue(cache({ status: "loading" }), "h", from, t0 + 5000, now)).toBe(false);
  });
});
