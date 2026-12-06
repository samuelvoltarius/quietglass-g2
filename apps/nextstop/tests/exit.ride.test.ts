import { describe, expect, it } from "vitest";
import type { Journey, TransitLeg } from "../src/route/journey";
import type { RideStop } from "../src/transit/types";
import { buildSteps, guideState } from "../src/route/guide";
import { guideScene } from "../src/route/scene";
import { createRideMapper } from "../src/map/ride";
import { exitIsNext, rideCockpitModel } from "../src/cockpit/ride";
import { detectJourney, ridingFixes, type TrackFix } from "../src/route/detect";
import { WakeCalls, movePick, suggestExit } from "../src/ride/exit";
import { followRide } from "../src/ride/follow";
import { followScene } from "../src/cockpit/follow";
import { Companion } from "../src/speech/companion";

const NOW = new Date("2026-10-30T10:00:00Z");
const T0 = NOW.getTime();
const at = (minutes: number): Date => new Date(T0 + minutes * 60000);

/** Stops along a meridian, one every 0.005° (~550 m), `every` minutes apart. */
function stops(names: string, lon: number, firstMinutes: number, lat0 = 47.80, every = 2): RideStop[] {
  return [...names].map((name, index) => ({
    stop: { id: `${lon}-${name}`, name: `Halt ${name}`, lat: lat0 + index * 0.005, lon },
    scheduled: at(firstMinutes + index * every), expected: at(firstMinutes + index * every), source: "scheduled" as const, cancelled: false,
  }));
}
const leg = (line: string, tripId: string, list: RideStop[]): TransitLeg => ({ kind: "transit", line, headsign: list[list.length - 1]!.stop.name, tripId, stops: list });
function journey(...legs: TransitLeg[]): Journey {
  const first = legs[0]!.stops[0]!; const last = legs[legs.length - 1]!.stops.at(-1)!;
  return {
    legs, start: first.expected, end: last.expected, transfers: legs.length - 1,
    destination: { name: "Ziel", lat: last.stop.lat, lon: last.stop.lon },
  } as Journey;
}
const mapFor = (l: TransitLeg, nextIndex: number, now: Date) =>
  createRideMapper()({ key: l.tripId, stops: l.stops, nextIndex, now, fix: null, nowMs: 0 })!;

describe("a chosen connection: the exit is known", () => {
  // Bus 3 from A to D, then on foot: get off at D, not at the end of the line.
  const bus = leg("Bus 3", "trip-3", stops("ABCD", 13.04, -3));
  const steps = buildSteps(journey(bus));

  it("the ride page is the map, counting the minutes to the stop where this connection gets off", () => {
    const state = guideState(steps, NOW, null);
    expect(state.phase).toBe("ride");
    const frame = mapFor(bus, state.progress!.nextIndex, NOW);
    const scene = guideScene(state, NOW, null, "de", { rideMap: frame });
    expect(scene.kind).toBe("cockpit");
    expect(scene.images).toHaveLength(4);
    const model = rideCockpitModel({
      title: "FAHRT", line: bus.line, stops: bus.stops, frame, progress: state.progress!, now: NOW, locale: "de", hint: "", exitKnown: true,
    });
    expect(model.direction).toBe("AUSSTEIGEN · 3 MIN");
    expect(model.cells.find((cell) => cell.label === "ZIEL")!.value).toBe("D");
    // Without the map the old digits page stays.
    expect(guideScene(state, NOW, null, "de").kind).toBe("ride");
  });

  it("one stop before the exit the glasses say 'next stop: get off', and the companion says it once", () => {
    const late = at(2);
    const state = guideState(steps, late, null);
    expect(exitIsNext(bus.stops, state.progress!.nextIndex)).toBe(true);
    const model = rideCockpitModel({
      title: "FAHRT", line: bus.line, stops: bus.stops, frame: mapFor(bus, state.progress!.nextIndex, late), progress: state.progress!,
      now: late, locale: "de", hint: "", exitKnown: true,
    });
    expect(model.headline).toBe("D");
    expect(model.direction).toBe("NÄCHSTE AUSSTEIGEN");
    expect(model.cells[0]!.alert).toBe(true);
    const companion = new Companion();
    const said: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const a = companion.next({ journeyId: 1, state, now: late, walk: null, locale: "de", hasFix: false });
      if (a) said.push(a.text);
    }
    expect(said.filter((text) => text.startsWith("Am nächsten Halt aussteigen: "))).toHaveLength(1);
  });

  it("with a transfer: first the transfer stop is the exit, then the next leg's", () => {
    const first = leg("Bus 3", "trip-3", stops("ABC", 13.04, -3));
    const second = leg("O-Bus 7", "trip-7", stops("XYZ", 13.06, 6, 47.81));
    const both = buildSteps(journey(first, second));
    const onFirst = guideState(both, NOW, null);
    expect(onFirst.step.kind === "transit" && onFirst.step.leg.tripId).toBe("trip-3");
    const words = (state: ReturnType<typeof guideState>, now: Date) => {
      const l = (state.step as { leg: TransitLeg }).leg;
      return rideCockpitModel({
        title: "", line: l.line, stops: l.stops, frame: mapFor(l, state.progress!.nextIndex, now), progress: state.progress!, now, locale: "de", hint: "", exitKnown: true,
      });
    };
    expect(words(onFirst, NOW).cells.find((cell) => cell.label === "ZIEL")!.value).toBe("C");
    // The transfer stop is next: the wake-up call is for it, not for the end of the journey.
    expect(words(onFirst, NOW).direction).toBe("NÄCHSTE AUSSTEIGEN");
    expect(words(onFirst, NOW).headline).toBe("C");
    const later = at(8);
    const onSecond = guideState(both, later, null);
    expect(onSecond.step.kind === "transit" && onSecond.step.leg.tripId).toBe("trip-7");
    expect(onSecond.phase).toBe("ride");
    expect(words(onSecond, later).cells.find((cell) => cell.label === "ZIEL")!.value).toBe("Z");
  });
});

describe("telling the connection from the movement", () => {
  // Two connections leaving now: Bus 3 runs north on 13.04, Bus 5 north on 13.08 (3 km apart).
  const bus3 = journey(leg("Bus 3", "trip-3", stops("ABCDEF", 13.04, -2)));
  const bus5 = journey(leg("Bus 5", "trip-5", stops("ABCDEF", 13.08, -2)));
  /** A fix every 5 s for `seconds`, moving north along `lon` at `kmh`, ending now. */
  const ride = (lon: number, kmh: number, seconds = 40, lat0 = 47.801): TrackFix[] => {
    const out: TrackFix[] = [];
    for (let s = 0; s <= seconds; s += 5) out.push({ t: T0 - (seconds - s) * 1000, lat: lat0 + ((kmh / 3.6) * s) / 110540, lon });
    return out;
  };

  it("takes the one connection whose vehicle the passenger moves along", () => {
    const found = detectJourney([bus5, bus3], ride(13.04, 30), T0);
    expect(found).toMatchObject({ kind: "found", index: 1 });
  });

  it("guesses nothing when two connections fit (two lines on one road)", () => {
    const twin = journey(leg("Bus 4", "trip-4", stops("ABCDEF", 13.04, -1)));
    expect(detectJourney([bus3, twin], ride(13.04, 30), T0).kind).toBe("ambiguous");
  });

  it("two connections with the same vehicle are one: the first is taken", () => {
    expect(detectJourney([bus3, bus3], ride(13.04, 30), T0)).toMatchObject({ kind: "found", index: 0 });
  });

  it("takes nothing without a ride: walking pace, too short, beside the line, the wrong way, or the wrong time", () => {
    expect(ridingFixes(ride(13.04, 5), T0)).toBeNull();
    expect(detectJourney([bus3], ride(13.04, 5), T0).kind).toBe("none");
    expect(detectJourney([bus3], ride(13.04, 30, 20), T0).kind).toBe("none");
    expect(detectJourney([bus3], ride(13.06, 30), T0).kind).toBe("none");
    const southward = ride(13.04, 30).map((fix, i, all) => ({ ...fix, lat: all[all.length - 1 - i]!.lat }));
    expect(detectJourney([bus3], southward, T0).kind).toBe("none");
    const tomorrow = journey(leg("Bus 3", "trip-3", stops("ABCDEF", 13.04, 600)));
    expect(detectJourney([tomorrow], ride(13.04, 30), T0).kind).toBe("none");
  });

  it("does not take a vehicle again that the passenger said was wrong", () => {
    expect(detectJourney([bus3], ride(13.04, 30), T0, new Set(["trip-3"])).kind).toBe("none");
  });
});

describe("following without a destination: where to get off", () => {
  const list = stops("ABCDE", 13.04, -3);
  const ride = { line: "Bus 3", headsign: "Halt E", stops: list };

  it("suggests the first stop ahead near a saved destination, and nothing without one", () => {
    const home = { name: "Heim", lat: list[3]!.stop.lat + 0.001, lon: 13.0405 };
    expect(suggestExit(list, 1, [home])).toEqual({ index: 3, place: home });
    expect(suggestExit(list, 1, [{ name: "Weit", lat: 48.2, lon: 16.4 }])).toBeNull();
    expect(suggestExit(list, 4, [home])).toBeNull();
  });

  it("a swipe moves the marked stop, never behind the bus or past the end", () => {
    expect(movePick(2, 1, 1, 4)).toBe(3);
    expect(movePick(1, -1, 1, 4)).toBe(1);
    expect(movePick(4, 1, 1, 4)).toBe(4);
  });

  it("while a stop is marked, the page asks and a tap takes it", () => {
    const state = followRide(ride, 0, at(-3), NOW, null)!;
    expect(state.phase).toBe("riding");
    const dep = { line: "Bus 3", headsign: "Halt E", inMinutes: -3, scheduled: at(-3), expected: at(-3), source: "scheduled" as const, cancelled: false, tripId: "t" };
    const scene = followScene(dep, state, NOW, "de", false, null, { picking: list[3]! });
    expect(scene.view.footer).toBe("Tippen = hier aussteigen · Wischen = wählen · 2× = Ende");
    const map = createRideMapper()({ key: "t", stops: state.phase === "riding" ? state.stops : [], nextIndex: 1, now: NOW, fix: null, nowMs: 0 });
    expect(followScene(dep, state, NOW, "de", false, map).view.footer).toContain("Wischen = Ausstieg");
  });

  it("the wake-up call comes exactly once per ride and exit", () => {
    const calls = new WakeCalls();
    expect(calls.due("t:3", false)).toBe(false);
    expect(calls.due("t:3", true)).toBe(true);
    expect(calls.due("t:3", true)).toBe(false);
    expect(calls.due("t:4", true)).toBe(true);
  });
});
