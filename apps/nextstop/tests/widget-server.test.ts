import { describe, expect, it, vi } from "vitest";
// @ts-expect-error - plain ESM example server without type declarations
import * as server from "../examples/nextstop-widget.mjs";

const NOW = new Date("2026-12-07T13:00:00Z"); // 14:00 in Vienna
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60000).toISOString();
const stopTime = (minutes: number, over: Record<string, unknown> = {}) => ({
  routeShortName: "O-Bus 3", headsign: "Itzling West", tripId: `t${minutes}`, realTime: false,
  place: { name: "Salzburg Mirabellplatz", scheduledDeparture: at(minutes), departure: at(minutes), track: "A" },
  ...over,
});
const RAW = {
  stopTimes: [
    stopTime(-5),
    stopTime(4, { realTime: true, place: { name: "Salzburg Mirabellplatz", scheduledDeparture: at(2), departure: at(4), track: "A" } }),
    stopTime(3),
    stopTime(9, { cancelled: true }),
    stopTime(12, { headsign: "Salzburg Hauptbahnhof (Südtiroler Platz) Bussteig F" }),
  ],
};

describe("NextStop widget server: display strings", () => {
  it("rows: soonest first, gone ones dropped, delay / timetable / cancelled marked", () => {
    const data = server.widgetData(RAW, { lang: "de", zone: "Europe/Vienna", now: NOW });
    const rows = data.list.split("\n");
    expect(rows[0]).toBe("14:03 O-Bus 3 Itzling West ~");
    expect(rows[1]).toBe("14:04 O-Bus 3 Itzling We… +2");
    expect(rows[2]).toBe("14:09 O-Bus 3 Itz… fällt aus");
    expect(rows).toHaveLength(4);
    expect(data.head).toBe("Salzburg Mirabellplatz");
    expect(data.note).toBe("● live · Stand 14:00");
  });

  it("every row fits its view; the expanded rows carry the track; English words", () => {
    const data = server.widgetData(RAW, { lang: "en", zone: "Europe/Vienna", now: NOW });
    for (const line of data.list.split("\n")) expect(line.length).toBeLessThanOrEqual(server.CARD_WIDTH);
    for (const line of data.wide.split("\n")) expect(line.length).toBeLessThanOrEqual(server.WIDE_WIDTH);
    expect(data.wide).toContain("· track A");
    expect(data.wide).toContain("cancelled");
    for (const field of ["head", "list", "wide", "note"]) expect(new TextEncoder().encode(data[field]).length).toBeLessThanOrEqual(512);
  });

  it("no departures and no stop say so; a bad zone falls back to Vienna", () => {
    expect(server.widgetData({ stopTimes: [] }, { lang: "en", now: NOW }).list).toBe("No departures");
    expect(server.placeholder("nostop", "de").list).toBe("Haltestelle in NextStop öffnen");
    expect(server.zoneOf("Mars/Olympus")).toBe("Europe/Vienna");
    expect(server.zoneOf("America/New_York")).toBe("America/New_York");
  });

  it("query: only a plain stop id, de/en and a zone get through", () => {
    expect(server.parseQuery("/nextstop/widget?stop=de-DELFI_at:45:50003:0:8&lang=en&tz=Europe/Berlin"))
      .toEqual({ stop: "de-DELFI_at:45:50003:0:8", lang: "en", zone: "Europe/Berlin" });
    expect(server.parseQuery("/nextstop/widget?stop=a%20b%3Cscript%3E").stop).toBe("");
    expect(server.parseQuery("/nextstop/widget").lang).toBe("de");
  });
});

describe("NextStop widget server: cache and upstream budget", () => {
  it("one upstream request per stop within the cache time, concurrent requests shared", async () => {
    let t = NOW.getTime();
    const fetchStopTimes = vi.fn(async () => RAW);
    const answer = server.createWidget({ fetchStopTimes, cacheMs: 50_000, clock: () => t });
    const q = { stop: "s1", lang: "de", zone: "Europe/Vienna" };
    await Promise.all([answer(q), answer(q)]);
    await answer(q);
    expect(fetchStopTimes).toHaveBeenCalledTimes(1);
    t += 51_000;
    await answer(q);
    expect(fetchStopTimes).toHaveBeenCalledTimes(2);
  });

  it("over the per-minute budget: the cached answer or 'busy', never another upstream call", async () => {
    const t = NOW.getTime();
    const fetchStopTimes = vi.fn(async () => RAW);
    const answer = server.createWidget({ fetchStopTimes, cacheMs: 0, perMinute: 2, clock: () => t });
    await answer({ stop: "a", lang: "de", zone: "Europe/Vienna" });
    await answer({ stop: "b", lang: "de", zone: "Europe/Vienna" });
    const third = await answer({ stop: "c", lang: "en", zone: "Europe/Vienna" });
    expect(fetchStopTimes).toHaveBeenCalledTimes(2);
    expect(third.list).toBe("No data right now");
  });

  it("an upstream failure keeps the last good answer", async () => {
    let t = NOW.getTime();
    let fail = false;
    const answer = server.createWidget({ fetchStopTimes: async () => { if (fail) throw new Error("down"); return RAW; }, cacheMs: 1000, clock: () => t });
    const q = { stop: "s", lang: "de", zone: "Europe/Vienna" };
    const good = await answer(q);
    fail = true;
    t += 5000;
    expect(await answer(q)).toEqual(good);
    expect((await answer({ ...q, stop: "" })).list).toBe("Haltestelle in NextStop öffnen");
  });
});
