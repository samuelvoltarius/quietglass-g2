import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetGestureDedupe } from "../src/input/gestures";
import { SESSION_KEY, encodeSession } from "../src/storage/session";
import type { Journey } from "../src/route/journey";
import { WALK_ROUTE } from "./fixtures/walk-streets";
import valhalla from "./fixtures/valhalla-walk.json";

// The real app on a fake bridge whose GPS moves: does a fix reach the map, on foot and on the bus?
const harness = vi.hoisted(() => ({ bridge: null as unknown }));
vi.mock("@evenrealities/even_hub_sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@evenrealities/even_hub_sdk")>()),
  waitForEvenAppBridge: async () => harness.bridge,
}));

const never = (): Promise<never> => new Promise(() => undefined);
type Fix = { latitude: number; longitude: number; accuracy?: number } | null;

function fakeBridge(stored: Record<string, string>, options: { fix?: () => Fix; silent?: boolean } = {}) {
  let onEvent: ((event: unknown) => void) | undefined;
  let onLocation: ((location: unknown) => void) | undefined;
  const state = { images: [] as string[], polls: 0, starts: 0, stops: 0, shutdowns: 0 };
  const bridge = {
    getLocalStorage: async (key: string) => stored[key] ?? "",
    setLocalStorage: async () => true,
    rebuildPageContainer: async () => true,
    createStartUpPageContainer: async () => 0,
    updateImageRawData: async (update: { containerName?: string }) => { state.images.push(update.containerName ?? ""); return "success"; },
    textContainerUpgrade: async () => true,
    startAppLocationUpdates: options.silent ? never : async () => { state.starts += 1; return true; },
    stopAppLocationUpdates: async () => { state.stops += 1; return true; },
    getAppLocation: options.silent ? never : async () => { state.polls += 1; return options.fix?.() ?? null; },
    audioControl: async () => true,
    shutDownPageContainer: async () => { state.shutdowns += 1; return true; },
    onAppLocationChanged: (callback: (location: unknown) => void) => { onLocation = callback; return () => undefined; },
    onEvenHubEvent: (callback: (event: unknown) => void) => { onEvent = callback; return () => undefined; },
    onDeviceStatusChanged: () => () => undefined,
  };
  return {
    bridge, state,
    ready: () => onEvent !== undefined && onLocation !== undefined,
    move: (lat: number, lon: number) => onLocation?.({ latitude: lat, longitude: lon, accuracy: 8 }),
    gesture: (eventType: number) => { resetGestureDedupe(); onEvent?.({ sysEvent: { eventType, eventSource: 1 } }); },
    leftTiles: () => state.images.filter((name) => name === "cockpit-nw" || name === "cockpit-sw").length,
  };
}

describe("GPS from the phone reaches the map", () => {
  let shift = 0;

  beforeEach(() => {
    shift = 0;
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + shift);
    vi.stubGlobal("document", { getElementById: () => null });
    vi.stubGlobal("navigator", { language: "de-AT" });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
    vi.stubGlobal("location", { search: "" });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function boot(fake: ReturnType<typeof fakeBridge>, answer: (url: string) => unknown): Promise<void> {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const body = answer(String(url));
      if (body === undefined) throw new Error("offline in this test");
      return { ok: true, status: 200, json: async () => body };
    }));
    harness.bridge = fake.bridge;
    vi.resetModules();
    await import("../src/main");
    await vi.waitFor(() => expect(fake.ready()).toBe(true));
  }

  // ---- on foot ----------------------------------------------------------------

  const shape = WALK_ROUTE.shape;
  const walkSession = (): string => {
    const now = Date.now();
    const first = shape[0]!; const last = shape[shape.length - 1]!;
    const destination = { name: "Heim", lat: last.lat, lon: last.lon };
    const start = new Date(now - 60_000); const end = new Date(now + 20 * 60_000);
    const journey = {
      legs: [{ kind: "walk", toName: "Heim", toLat: last.lat, toLon: last.lon, toDestination: true, fromLat: first.lat, fromLon: first.lon, metres: 1170, start, end }],
      start, end, transfers: 0, destination,
    } as unknown as Journey;
    return encodeSession({ savedAt: now, screen: "guide", stopId: null, follow: null, guide: { journey, target: destination, override: null } });
  };

  it("on foot: every noticeable move sends the map again, a tiny one does not", async () => {
    const fake = fakeBridge({ [SESSION_KEY]: walkSession() });
    await boot(fake, (url) => (url.includes("/route?") ? valhalla : undefined));
    const a = shape[Math.floor(shape.length * 0.2)]!;
    const b = shape[Math.floor(shape.length * 0.4)]!;
    const c = shape[Math.floor(shape.length * 0.6)]!;
    fake.move(a.lat, a.lon);
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThanOrEqual(2), { timeout: 5000 });

    shift += 5000;
    fake.move(b.lat, b.lon);
    const afterFirst = fake.leftTiles();
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThan(afterFirst === 0 ? 2 : 2));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const settled = fake.leftTiles();

    fake.move(b.lat + 0.00001, b.lon);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fake.leftTiles()).toBe(settled);

    shift += 5000;
    fake.move(c.lat, c.lon);
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThan(settled));
  }, 10000);

  // ---- on the bus -------------------------------------------------------------

  const PLACES = [[47.800, 13.040], [47.810, 13.040], [47.820, 13.040], [47.830, 13.040]] as const;
  const tripAnswer = (firstMinutes: number, geometry?: unknown): unknown => {
    const time = (index: number): string => new Date(Date.now() + (firstMinutes + index * 3) * 60000).toISOString();
    const place = (index: number): unknown => ({
      name: `Halt ${index}`, stopId: `s${index}`, lat: PLACES[index]![0], lon: PLACES[index]![1], scheduledArrival: time(index), scheduledDeparture: time(index),
    });
    return {
      legs: [{
        realTime: false, routeShortName: "7", headsign: "Halt 3", from: place(0), to: place(3), intermediateStops: [place(1), place(2)],
        ...(geometry ? { legGeometry: geometry } : {}),
      }],
    };
  };
  const followSession = (): string => {
    const now = Date.now();
    const departs = new Date(now - 4 * 60000);
    return encodeSession({
      savedAt: now, screen: "board", stopId: null, guide: null,
      follow: {
        departure: { line: "7", headsign: "Halt 3", inMinutes: -4, scheduled: departs, expected: departs, source: "scheduled", cancelled: false, tripId: "trip-7" },
        stop: { id: "s0", name: "Halt 0", lat: 47.800, lon: 13.040 },
      },
    });
  };
  const trips = (url: string): unknown => (url.includes("/api/v1/trip") ? tripAnswer(-4) : url.includes("/api/v1/map/stops") ? [] : undefined);

  it("on the bus: the map moves with the GPS, not with every fix", async () => {
    const fake = fakeBridge({ [SESSION_KEY]: followSession() });
    await boot(fake, trips);
    // First the page, from the timetable.
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThanOrEqual(2));
    shift += 6000;
    fake.move(47.8120, 13.040);
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThanOrEqual(4));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const settled = fake.leftTiles();
    fake.move(47.8121, 13.040); // 11 m: not noticeable on the map of a bus
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fake.leftTiles()).toBe(settled);
  });

  it("on the bus with no GPS at all: the map runs on the timetable and a double tap still reaches the exit", async () => {
    const fake = fakeBridge({ [SESSION_KEY]: followSession() }, { silent: true });
    await boot(fake, trips);
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThanOrEqual(2));
    fake.gesture(3);
    await vi.waitFor(() => expect(fake.state.shutdowns).toBe(1));
  });

  it("a GPS that went quiet during a ride is asked again, and started again after a long silence", async () => {
    let answer: Fix = null;
    const fake = fakeBridge({ [SESSION_KEY]: followSession() }, { fix: () => answer });
    await boot(fake, trips);
    await vi.waitFor(() => expect(fake.state.starts).toBe(1));
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThanOrEqual(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const polls = fake.state.polls;
    const sent = fake.leftTiles();
    answer = { latitude: 47.8120, longitude: 13.040, accuracy: 8 };
    shift += 16_000;
    await vi.waitFor(() => expect(fake.state.polls).toBeGreaterThan(polls), { timeout: 3000 });
    // The answer counts as a fix: the map leaves the timetable.
    await vi.waitFor(() => expect(fake.leftTiles()).toBeGreaterThan(sent), { timeout: 3000 });
    answer = null;
    shift += 70_000;
    await vi.waitFor(() => expect(fake.state.starts).toBe(2), { timeout: 3000 });
    expect(fake.state.stops).toBe(1);
  }, 10000);
});
