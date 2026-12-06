import { describe, expect, it } from "vitest";
import type { Departure, RideStop } from "../src/transit/types";
import { hafasShape } from "../src/transit/hafas";
import { motisShape } from "../src/transit/motis";
import { decodePolyline } from "../src/route/walk";
import { followRide, type Follow } from "../src/ride/follow";
import { POLL_AFTER_MS, RESTART_AFTER_MS, createGpsWatch } from "../src/ride/gps-watch";
import { mapProjector, markerFor, MAP_H, MAP_W } from "../src/map/camera";
import { RIDE_RULES, RIDE_SPANS_M, createRideMapper, rideCamera, rideCourse, ridePath, splitRide, type RideMapFrame } from "../src/map/ride";
import { drawRideMap } from "../src/map/ride-draw";
import { MAP_LEVELS } from "../src/map/draw";
import { composeRideTiles, followModel, followScene, rideMapModel } from "../src/cockpit/follow";
import { createFrame } from "../src/screen/frame";
import { pixelBackend } from "../src/screen/text";

const backend = pixelBackend();
const NOW = new Date("2026-10-30T10:00:00Z");
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60000);
const MS = 60000;

/** A bus line running 2 km north-east in four stops, two minutes apart; the road bends between the stops. */
const PLACES = [
  { lat: 47.800, lon: 13.040 }, { lat: 47.805, lon: 13.040 }, { lat: 47.805, lon: 13.050 }, { lat: 47.810, lon: 13.050 },
];
function stops(firstMinutes = -3): RideStop[] {
  return PLACES.map((place, index) => ({
    stop: { id: String(index), name: `Salzburg Halt ${"ABCD"[index]}`, ...place },
    scheduled: at(firstMinutes + index * 2), expected: at(firstMinutes + index * 2), source: "scheduled" as const, cancelled: false,
  }));
}
/** The real road: it passes the stops but swings out on the way between B and C. */
const SHAPE: [number, number][] = [
  [47.799, 13.040], [47.800, 13.040], [47.8025, 13.040], [47.805, 13.040],
  [47.806, 13.042], [47.806, 13.048], [47.805, 13.050], [47.8075, 13.050], [47.810, 13.050], [47.811, 13.050],
];
const dep: Departure = {
  line: "Bus 7", headsign: "Halt D", inMinutes: -3, scheduled: at(-3), expected: at(-3), source: "scheduled", track: "A", cancelled: false, tripId: "t1",
};
const riding = (position: { lat: number; lon: number } | null = null, now = NOW): Extract<Follow, { phase: "riding" }> => {
  const state = followRide({ line: "Bus 7", headsign: "Halt D", stops: stops() }, 0, at(-3), now, position);
  if (state?.phase !== "riding") throw new Error(`not riding: ${state?.phase}`);
  return state;
};

describe("the line of a ride from the backends", () => {
  it("decodes a real HAFAS polyline (precision 5) to the stop it starts at", () => {
    const [first] = decodePolyline("{mybHkurnAdP|IzQrBbOsIjIj@`OsJfFwWjSoY|H`GvM~IjMfPnRmQtF_JxQ", 5);
    expect(first!.lat).toBeCloseTo(47.8129, 2);
    expect(first!.lon).toBeCloseTo(13.0442, 2);
  });

  it("reads HAFAS' polyG, and nothing without it", () => {
    const common = { polyL: [{ crdEncYX: "{mybHkurnAdP|IzQrB" }] };
    expect(hafasShape({ polyG: { polyXL: [0] } }, common)).toHaveLength(3);
    expect(hafasShape({}, common)).toBeUndefined();
    expect(hafasShape({ polyG: { polyXL: [7] } }, common)).toBeUndefined();
  });

  it("reads MOTIS' legGeometry at its own precision, also where a longitude does not fit 32 bits", () => {
    const encode = (values: number[]): string => values.map((value) => {
      let rest = value < 0 ? -2 * value - 1 : 2 * value;
      let out = "";
      while (rest >= 32) { out += String.fromCharCode((rest % 32 + 32) + 63); rest = Math.floor(rest / 32); }
      return out + String.fromCharCode(rest + 63);
    }).join("");
    const sydney = encode([-338688000, 1512093000, 1000, 2000]);
    const shape = motisShape({ legGeometry: { points: sydney, precision: 7 } })!;
    expect(shape[0]![0]).toBeCloseTo(-33.8688, 5);
    expect(shape[0]![1]).toBeCloseTo(151.2093, 5);
    expect(shape[1]![1]).toBeCloseTo(151.2095, 5);
    expect(motisShape({ legGeometry: { points: sydney } })).toBeUndefined();
    expect(motisShape({})).toBeUndefined();
  });
});

describe("the path of a ride", () => {
  it("follows the shape when there is one, cut to the ride, with each stop a point of it", () => {
    const path = ridePath(stops(), SHAPE)!;
    expect(path.exact).toBe(true);
    expect(path.stopAt).toHaveLength(4);
    // Cut at the first and the last stop, and the swing between B and C is in.
    expect(path.points[0]).toEqual(expect.objectContaining({ lat: expect.closeTo(47.800, 5) }));
    expect(path.points[path.points.length - 1]!.lat).toBeCloseTo(47.810, 5);
    expect(path.points.some((point) => point.lat === 47.806)).toBe(true);
    [...path.stopAt].forEach((index, i) => {
      expect(path.points[index]!.lat).toBeCloseTo(PLACES[i]!.lat, 3);
      if (i > 0) expect(index).toBeGreaterThan(path.stopAt[i - 1]!);
    });
  });

  it("joins the stops with straight lines without a shape", () => {
    const path = ridePath(stops())!;
    expect(path.exact).toBe(false);
    expect(path.points).toEqual(PLACES);
    expect(path.stopAt).toEqual([0, 1, 2, 3]);
  });

  it("does not trust a shape the stops do not lie on", () => {
    const elsewhere: [number, number][] = [[48.2, 16.3], [48.3, 16.4]];
    expect(ridePath(stops(), elsewhere)!.exact).toBe(false);
    expect(ridePath(stops(), [[47.8, 13.04]])!.exact).toBe(false);
  });

  it("gives up on too little data, so the ride keeps its ring", () => {
    expect(ridePath(stops().slice(0, 1))).toBeNull();
    expect(ridePath([])).toBeNull();
    const noCoordinates = stops().map((entry, index) => (index === 1 ? { ...entry, stop: { ...entry.stop, lat: 0, lon: 0 } } : entry));
    expect(ridePath(noCoordinates)).toBeNull();
    const samePlace = stops().map((entry) => ({ ...entry, stop: { ...entry.stop, lat: 47.8, lon: 13.04 } }));
    expect(ridePath(samePlace)).toBeNull();
  });

  it("keeps the visits of a line that runs back along itself in their order", () => {
    const there = stops().slice(0, 3);
    const back = [...there, { ...there[1]!, expected: at(4) }, { ...there[0]!, expected: at(6) }];
    const line: [number, number][] = [[47.800, 13.040], [47.805, 13.040], [47.805, 13.050], [47.805, 13.040], [47.800, 13.040]];
    const path = ridePath(back, line)!;
    expect(path.exact).toBe(true);
    expect(path.stopAt).toEqual([...path.stopAt].sort((a, b) => a - b));
    // On the way back, the search stays on the way back: past stop 3, stop 4 is next, not the outbound visit.
    const course = rideCourse(path, back, 4, at(5), { lat: 47.8025, lon: 13.040 });
    expect(course.nextIndex).toBe(4);
  });
});

describe("where the bus is", () => {
  const path = ridePath(stops(), SHAPE)!;

  it("with GPS: on the line, unestimated", () => {
    const course = rideCourse(path, stops(), 2, NOW, { lat: 47.8061, lon: 13.045, accuracy: 10 });
    expect(course.estimated).toBe(false);
    expect(course.at.lat).toBeCloseTo(47.806, 4);
    expect(course.nextIndex).toBe(2);
  });

  it("with GPS: a stop just passed is no longer next, whatever the nearest stop says", () => {
    const course = rideCourse(path, stops(), 1, NOW, { lat: 47.8058, lon: 13.0415, accuracy: 10 });
    expect(course.nextIndex).toBe(2);
  });

  it("with GPS: a bus behind its timetable still has the stop ahead of it as next", () => {
    const course = rideCourse(path, stops(), 2, NOW, { lat: 47.8035, lon: 13.0401, accuracy: 10 });
    expect(course.estimated).toBe(false);
    expect(course.nextIndex).toBe(1);
  });

  it("without GPS: between the two stops by the clock, flagged as an estimate", () => {
    const stretch = stops();
    const halfway = new Date((stretch[0]!.expected.getTime() + stretch[1]!.expected.getTime()) / 2);
    const course = rideCourse(ridePath(stretch)!, stretch, 1, halfway, null);
    expect(course.estimated).toBe(true);
    expect(course.at.lat).toBeCloseTo(47.8025, 3);
    expect(course.at.lon).toBeCloseTo(13.040, 5);
  });

  it("a bus behind its timetable waits at the next stop on the map, not beyond it", () => {
    const course = rideCourse(path, stops(), 1, at(30), null);
    expect(course.at.lat).toBeCloseTo(47.805, 3);
    expect(course.at.lon).toBeCloseTo(13.040, 3);
  });

  it("a fix far from the line, or a vague one, does not place the bus", () => {
    expect(rideCourse(path, stops(), 1, NOW, { lat: 47.9, lon: 13.2, accuracy: 10 }).estimated).toBe(true);
    expect(rideCourse(path, stops(), 1, NOW, { lat: 47.803, lon: 13.040, accuracy: 900 }).estimated).toBe(true);
  });

  it("splits the line at the passenger and turns the map along it", () => {
    const here = { lat: 47.8025, lon: 13.040 };
    const { behind, ahead } = splitRide(path, 1, here);
    expect(behind[behind.length - 1]).toEqual(ahead[0]);
    expect(ahead[ahead.length - 1]!.lat).toBeCloseTo(47.810, 5);
    const view = rideCamera(path, 1, here);
    expect(view.bearing).toBe(0);
    expect(RIDE_SPANS_M).toContain(view.spanM);
    // The next stop is on the picture, ahead of the arrow.
    const stop = mapProjector(view)({ lat: 47.805, lon: 13.040 });
    expect(stop.y).toBeLessThan(markerFor(view.bearing).y);
    expect(stop.y).toBeGreaterThan(0);
  });
});

describe("sending the ride map only when it shows", () => {
  const ask = (mapper: ReturnType<typeof createRideMapper>, lat: number, nowMs: number, nextIndex = 1): RideMapFrame =>
    mapper({ key: "t", stops: stops(), shape: SHAPE, nextIndex, now: NOW, fix: { lat, lon: 13.040 }, nowMs })!;

  it("keeps the view for a small move, for a moment, and moves on after a noticeable one", () => {
    const mapper = createRideMapper();
    const first = ask(mapper, 47.801, 0);
    const span = first.map.view.spanM;
    const metres = RIDE_RULES.moveM(span);
    const degrees = metres / 110540;
    expect(ask(mapper, 47.801 + degrees / 2, 20_000).map.view).toBe(first.map.view);
    expect(ask(mapper, 47.801 + degrees * 1.2, RIDE_RULES.minMs - 1).map.view).toBe(first.map.view);
    expect(ask(mapper, 47.801 + degrees * 1.2, RIDE_RULES.minMs).map.view).not.toBe(first.map.view);
  });

  it("leaves the left tiles alone while only the words change, and changes them when the bus moved", () => {
    const mapper = createRideMapper();
    const state = riding();
    const frame = ask(mapper, 47.801, 0);
    const model = rideMapModel(dep, state, frame, NOW, "de");
    const one = composeRideTiles(model, frame, backend);
    const clock = composeRideTiles({ ...model, clock: "12:34" }, frame, backend);
    expect(clock.keys[0]).toBe(one.keys[0]);
    expect(clock.keys[2]).toBe(one.keys[2]);
    expect(clock.keys[1]).not.toBe(one.keys[1]);
    const moved = ask(mapper, 47.804, 60_000);
    const two = composeRideTiles(model, moved, backend);
    expect(two.keys[0]).not.toBe(one.keys[0]);
  });

  it("a new next stop shows at once, without waiting for the view", () => {
    const mapper = createRideMapper();
    const first = ask(mapper, 47.8045, 0);
    const second = mapper({ key: "t", stops: stops(), shape: SHAPE, nextIndex: 2, now: NOW, fix: { lat: 47.8058, lon: 13.0415 }, nowMs: 1000 })!;
    expect(second.map.view).toBe(first.map.view);
    expect(second.nextIndex).toBe(2);
    expect(second.map.nextIndex).toBe(2);
  });

  it("starts over with another ride, and answers null for one without enough data", () => {
    const mapper = createRideMapper();
    expect(mapper({ key: "a", stops: stops().slice(0, 1), nextIndex: 0, now: NOW, fix: null, nowMs: 0 })).toBeNull();
    expect(mapper({ key: "b", stops: stops(), nextIndex: 1, now: NOW, fix: null, nowMs: 0 })).not.toBeNull();
  });
});

describe("the ride cockpit", () => {
  const frameFor = (fix: { lat: number; lon: number } | null, shape?: readonly (readonly [number, number])[]): RideMapFrame =>
    createRideMapper()({ key: "t", stops: stops(), shape, nextIndex: 1, now: NOW, fix, nowMs: 0 })!;

  it("says the next stop big, the minutes to getting off under it, and what the position rests on", () => {
    const gps = rideMapModel(dep, riding({ lat: 47.8025, lon: 13.04 }), frameFor({ lat: 47.8025, lon: 13.04 }, SHAPE), NOW, "de");
    expect(gps.headline).toBe("HALT B");
    expect(gps.direction).toBe("AUSSTEIGEN · 3 MIN");
    expect(gps.cells.map((cell) => cell.label)).toEqual(["HALT IN", "NOCH", "LINIE", "ZIEL", "AN", "QUELLE"]);
    expect(gps.cells[1]!.value).toBe("3");
    expect(gps.cells[5]!.value).toBe("GPS");
    expect(gps.hint).toContain("GPS");
    const clock = rideMapModel(dep, riding(), frameFor(null), NOW, "de");
    expect(clock.cells[5]!.value).toBe("FAHRPLAN");
    expect(clock.hint).toContain("Fahrplan");
    expect(rideMapModel(dep, riding(), frameFor(null), NOW, "en").direction).toBe("GET OFF · 3 MIN");
  });

  it("is the map with a shape, without a shape, with and without GPS, and the same page kind as the ring", () => {
    const state = riding();
    const ring = followScene(dep, state, NOW, "de");
    for (const frame of [frameFor(null, SHAPE), frameFor(null), frameFor({ lat: 47.8025, lon: 13.04 }, SHAPE), frameFor({ lat: 47.8025, lon: 13.04 })]) {
      const scene = followScene(dep, state, NOW, "de", false, frame);
      expect(scene.kind).toBe(ring.kind);
      expect(scene.images).toHaveLength(4);
      expect(scene.images[0]!.key).not.toBe(ring.images[0]!.key);
    }
  });

  it("keeps today's view without a map, and before the bus has come", () => {
    const state = riding();
    expect(followScene(dep, state, NOW, "de", false, null).images.map((image) => image.key))
      .toEqual(followScene(dep, state, NOW, "de").images.map((image) => image.key));
    const coming = followRide({ line: "7", headsign: "D", stops: stops(5) }, 0, at(5), NOW, null)!;
    expect(coming.phase).toBe("coming");
    expect(followScene(dep, coming, NOW, "de", false, frameFor(null)).images.map((image) => image.key))
      .toEqual(followScene(dep, coming, NOW, "de").images.map((image) => image.key));
    expect(followModel(dep, state, NOW, "de").ring.sub).toBeDefined();
  });

  it("still arms the end of the ride", () => {
    const scene = followScene(dep, riding(), NOW, "de", true, frameFor(null));
    expect(scene.view.footer).toBe("Nochmal tippen = Fahrt abbrechen · 2× = abbrechen");
  });

  it("draws the way ahead bright, the arrow at the marker, the next stop as a ring, the arrow dimmer when estimated", () => {
    const draw = (frame: RideMapFrame) => {
      const out = createFrame(MAP_W, MAP_H);
      drawRideMap(out, frame.map, backend);
      return { out, level: (x: number, y: number) => out.pixels[Math.round(y) * MAP_W + Math.round(x)]! };
    };
    const measured = frameFor({ lat: 47.8025, lon: 13.04 }, SHAPE);
    const { level } = draw(measured);
    const marker = markerFor(measured.map.view.bearing);
    expect(level(marker.x, marker.y - 4)).toBe(MAP_LEVELS.mark);
    const toPixel = mapProjector(measured.map.view);
    const stop = toPixel(PLACES[1]!);
    // The ring around the stop: bright at 8 px, the dot in the middle.
    expect(level(stop.x + 8, stop.y)).toBe(MAP_LEVELS.mark);
    expect(level(stop.x, stop.y)).toBe(MAP_LEVELS.mark);
    // Between arrow and stop, the route.
    expect(level(marker.x, (marker.y - 20 + stop.y + 16) / 2)).toBe(MAP_LEVELS.route);

    const estimate = frameFor(null, SHAPE);
    expect(estimate.estimated).toBe(true);
    const dim = draw(estimate);
    const place = markerFor(estimate.map.view.bearing);
    const seen = dim.level(place.x, place.y - 4);
    expect(seen).toBeGreaterThan(0);
    expect(seen).toBeLessThan(MAP_LEVELS.mark);
  });
});

describe("the GPS watch", () => {
  it("asks after a short silence, starts again after a long one, and only when a trip needs it", () => {
    const watch = createGpsWatch(0);
    expect(watch.due(POLL_AFTER_MS - 1, true)).toBeNull();
    expect(watch.due(POLL_AFTER_MS, false)).toBeNull();
    expect(watch.due(POLL_AFTER_MS, true)).toBe("poll");
    expect(watch.due(POLL_AFTER_MS + 2000, true)).toBeNull();
    expect(watch.due(POLL_AFTER_MS * 2, true)).toBe("poll");
    expect(watch.due(RESTART_AFTER_MS, true)).toBe("restart");
    expect(watch.due(RESTART_AFTER_MS + 2000, true)).toBeNull();
  });

  it("stays quiet while fixes arrive", () => {
    const watch = createGpsWatch(0);
    for (let t = 0; t < 10 * MS; t += 5000) { watch.fix(t); expect(watch.due(t + 2000, true)).toBeNull(); }
  });

  it("tries again soon after a start that failed", () => {
    const watch = createGpsWatch(0);
    watch.started(1000, false);
    expect(watch.due(1000 + POLL_AFTER_MS, true)).toBe("restart");
  });
});
