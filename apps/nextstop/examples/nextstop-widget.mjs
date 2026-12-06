#!/usr/bin/env node
/**
 * NextStop dashboard card server (Even Hub widget, Even App 2.5.0+).
 *
 * The Even App polls `GET /nextstop/widget?stop=<id>&lang=de|en&tz=<IANA zone>` by itself, about once a
 * minute, while NextStop is installed on the dashboard. The widget can only bind finished strings, so this
 * server turns the Transitous departures of ONE public stop into display text and nothing else:
 *
 *  - read-only: it asks Transitous (or MOTIS_URL) for `stoptimes` of the given stop id, no other service;
 *  - no user data: the request carries a public stop id, a language and a time zone - no position, no
 *    favourites, no device id - and nothing about a request is logged or stored;
 *  - frugal: answers are cached per stop/language/zone for CACHE_SECONDS, and at most UPSTREAM_PER_MINUTE
 *    requests per minute leave for Transitous (beyond that: the cached answer, or "busy");
 *  - put a rate limit per client in front of it (nginx `limit_req`), and keep it on 127.0.0.1.
 *
 * Env: PORT (8491), HOST (127.0.0.1), MOTIS_URL (https://api.transitous.org), CACHE_SECONDS (50),
 *      UPSTREAM_PER_MINUTE (120). Zero dependencies, Node 18+.
 */
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const ROUTE = "/nextstop/widget";
const STOP_ID = /^[A-Za-z0-9_:.\-]{1,160}$/;

/** Text rows that fit the card (320 px) and the expanded view (528 px) at the fixed size 20. */
export const CARD_WIDTH = 28;
export const WIDE_WIDTH = 46;
export const CARD_ROWS = 6;
export const WIDE_ROWS = 7;

const WORDS = {
  de: { none: "Keine Abfahrten", noStop: "Haltestelle in NextStop öffnen", busy: "Gerade keine Daten", live: "● live", plan: "Fahrplan", at: "Stand", track: "Steig", cancelled: "fällt aus" },
  en: { none: "No departures", noStop: "Open a stop in NextStop", busy: "No data right now", live: "● live", plan: "timetable", at: "as of", track: "track", cancelled: "cancelled" },
};

function fit(text, width) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length <= width ? clean : `${clean.slice(0, Math.max(1, width - 1)).trimEnd()}…`;
}

/** "Salzburg Mirabellplatz" stays, "Salzburg Hbf (Südtiroler Platz)" loses the brackets. */
function stopName(name) {
  return String(name ?? "").replace(/\s*\([^)]*\)\s*/g, " ").trim();
}

/** A valid IANA zone or the fallback; Intl throws on an unknown one. */
export function zoneOf(raw) {
  const zone = typeof raw === "string" && /^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+){0,2}$/.test(raw) ? raw : "Europe/Vienna";
  try {
    new Intl.DateTimeFormat("de-AT", { timeZone: zone });
    return zone;
  } catch {
    return "Europe/Vienna";
  }
}

function clockIn(date, zone) {
  return new Intl.DateTimeFormat("de-AT", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

/** The departures of a MOTIS `stoptimes` answer, soonest first, without the ones already gone. */
export function departuresOf(raw, now) {
  const list = Array.isArray(raw?.stopTimes) ? raw.stopTimes : [];
  const out = [];
  for (const entry of list) {
    const place = entry?.place ?? {};
    const scheduled = new Date(place.scheduledDeparture ?? "");
    if (Number.isNaN(scheduled.getTime())) continue;
    const live = entry.realTime === true;
    const liveTime = live ? new Date(place.departure ?? "") : null;
    const expected = liveTime && !Number.isNaN(liveTime.getTime()) ? liveTime : scheduled;
    if (expected.getTime() < now.getTime() - 60_000) continue;
    out.push({
      line: String(entry.routeShortName || entry.displayName || "?").trim(),
      headsign: String(entry.headsign ?? "").trim(),
      scheduled, expected, live,
      delay: live ? Math.round((expected.getTime() - scheduled.getTime()) / 60000) : 0,
      track: place.track || place.scheduledTrack || "",
      cancelled: entry.cancelled === true || entry.tripCancelled === true,
      stop: place.name ?? "",
    });
  }
  return out.sort((a, b) => a.expected - b.expected);
}

/** One row: `14:07 O-Bus 3 Itzling West +2` - time, line, destination, then the delay or `~` (timetable). */
export function row(dep, width, zone, words, withTrack = false) {
  const mark = dep.cancelled ? ` ${words.cancelled}` : !dep.live ? " ~" : dep.delay > 0 ? ` +${dep.delay}` : dep.delay < 0 ? ` ${dep.delay}` : "";
  const track = withTrack && dep.track ? ` · ${words.track} ${dep.track}` : "";
  const head = `${clockIn(dep.cancelled ? dep.scheduled : dep.expected, zone)} ${dep.line} `;
  const room = width - head.length - mark.length - track.length;
  return `${head}${room > 3 ? fit(dep.headsign, room) : ""}${mark}${track}`.trimEnd();
}

/** The widget answer: finished strings only (the widget cannot compute). */
export function widgetData(raw, { lang = "de", zone = "Europe/Vienna", now = new Date() } = {}) {
  const words = WORDS[lang] ?? WORDS.de;
  const deps = departuresOf(raw, now);
  const name = stopName(deps[0]?.stop || raw?.place?.name || "NextStop");
  const anyLive = deps.some((dep) => dep.live);
  const note = `${anyLive ? words.live : words.plan} · ${words.at} ${clockIn(now, zone)}`;
  if (deps.length === 0) return { head: fit(name, WIDE_WIDTH), list: words.none, wide: words.none, note };
  return {
    head: fit(name, WIDE_WIDTH),
    list: deps.slice(0, CARD_ROWS).map((dep) => row(dep, CARD_WIDTH, zone, words)).join("\n"),
    wide: deps.slice(0, WIDE_ROWS).map((dep) => row(dep, WIDE_WIDTH, zone, words, true)).join("\n"),
    note,
  };
}

/** What the card shows without a usable stop, or when Transitous cannot be reached. */
export function placeholder(kind, lang = "de") {
  const words = WORDS[lang] ?? WORDS.de;
  const text = kind === "nostop" ? words.noStop : words.busy;
  return { head: "NextStop", list: text, wide: text, note: "" };
}

/** Request parameters, checked: a public stop id, de/en, an IANA zone. */
export function parseQuery(url) {
  const params = new URL(url, "http://local").searchParams;
  const stop = params.get("stop") ?? "";
  const lang = params.get("lang") === "en" ? "en" : "de";
  return { stop: STOP_ID.test(stop) ? stop : "", lang, zone: zoneOf(params.get("tz")) };
}

/** Cache + upstream budget around a fetcher; everything injectable for tests. */
export function createWidget({ fetchStopTimes, cacheMs = 50_000, perMinute = 120, clock = () => Date.now() }) {
  const cache = new Map();
  const pending = new Map();
  let windowStart = clock();
  let used = 0;
  const budget = () => {
    const t = clock();
    if (t - windowStart >= 60_000) { windowStart = t; used = 0; }
    if (used >= perMinute) return false;
    used += 1;
    return true;
  };
  return async function answer(query) {
    if (!query.stop) return placeholder("nostop", query.lang);
    const key = `${query.stop}|${query.lang}|${query.zone}`;
    const hit = cache.get(key);
    const t = clock();
    if (hit && t - hit.at < cacheMs) return hit.data;
    if (pending.has(key)) return pending.get(key);
    if (!budget()) return hit?.data ?? placeholder("busy", query.lang);
    const job = (async () => {
      try {
        const raw = await fetchStopTimes(query.stop);
        const data = widgetData(raw, { lang: query.lang, zone: query.zone, now: new Date(clock()) });
        cache.set(key, { at: clock(), data });
        if (cache.size > 5000) cache.delete(cache.keys().next().value);
        return data;
      } catch {
        return hit?.data ?? placeholder("busy", query.lang);
      } finally {
        pending.delete(key);
      }
    })();
    pending.set(key, job);
    return job;
  };
}

function motisFetcher(base) {
  return async (stopId) => {
    const url = new URL(`${base.replace(/\/+$/, "")}/api/v1/stoptimes`);
    url.searchParams.set("stopId", stopId);
    url.searchParams.set("n", "10");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "NextStop widget (Quietglass)" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  };
}

export function startServer({
  port = Number(process.env.PORT ?? 8491),
  host = process.env.HOST ?? "127.0.0.1",
  motisUrl = process.env.MOTIS_URL ?? "https://api.transitous.org",
  cacheSeconds = Number(process.env.CACHE_SECONDS ?? 50),
  perMinute = Number(process.env.UPSTREAM_PER_MINUTE ?? 120),
} = {}) {
  const answer = createWidget({ fetchStopTimes: motisFetcher(motisUrl), cacheMs: cacheSeconds * 1000, perMinute });
  const server = createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (req.method !== "GET" || (path !== ROUTE && path !== "/health")) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
      return;
    }
    if (path === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    const data = await answer(parseQuery(req.url ?? ""));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    }).end(JSON.stringify(data));
  });
  server.listen(port, host, () => console.log(`nextstop-widget on http://${host}:${port}${ROUTE}`));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startServer();
