import type { Locale } from "../i18n";
import { t } from "../messages";
import { waitText } from "../route/journey";
import { stopNamer } from "../glasses/view";
import type { RideStop } from "../transit/types";
import { minutesUntil } from "../transit/types";
import { blit, createFrame, frameKey, tiles } from "../screen/frame";
import type { TextBackend } from "../screen/text";
import type { RideMapFrame } from "../map/ride";
import { renderRideMap } from "../map/ride-draw";
import { drawChrome, type ChromeModel, type ComposedTiles } from "./compose";
import { hhmm, type CockpitCell } from "./model";

/**
 * The right half beside the ride map, shared by a followed bus and the ride of
 * a guided connection: the next stop big, under it the minutes to getting off
 * (at the stop where this ride ends: the destination stop, a transfer, or -
 * when nobody said where - the end of the line). One stop before a known exit
 * the line under the stop says so ("NÄCHSTE AUSSTEIGEN") and the first cell is
 * framed: the wake-up call on the glasses.
 */

const upper = (text: string): string => text.toUpperCase();

export interface RideWords {
  readonly title: string;
  readonly line: string;
  /** The stops of this ride, from the boarding stop to the stop to get off at. */
  readonly stops: readonly RideStop[];
  readonly frame: RideMapFrame;
  /** The tracker's next stop and whether the bus is arriving there. */
  readonly progress: { readonly nextIndex: number; readonly arriving: boolean };
  readonly now: Date;
  readonly locale: Locale;
  readonly hint: string;
  /** The last of `stops` is where the passenger gets off (chosen, or the end of a planned ride). */
  readonly exitKnown: boolean;
}

/** True when the next stop is the one to get off at (and it is not the first). */
export function exitIsNext(stops: readonly RideStop[], nextIndex: number): boolean {
  return stops.length > 1 && nextIndex >= stops.length - 1;
}

export function rideCockpitModel(words: RideWords): ChromeModel {
  const { stops, frame, progress, now, locale } = words;
  const last = stops[stops.length - 1]!;
  const short = (stop: RideStop, width: number): string => stopNamer(stops.map((s) => s.stop.name), width)(stop.stop.name);
  const nextIndex = Math.min(frame.nextIndex, stops.length - 1);
  const next = stops[nextIndex]!;
  const arriving = nextIndex === progress.nextIndex && progress.arriving;
  const wake = words.exitKnown && exitIsNext(stops, nextIndex);
  const basis = t(locale, frame.estimated ? "g.basisClock" : "g.basisGps");
  const exit = minutesUntil(last.expected, now) <= 0 ? t(locale, "g.now") : waitText(last.expected, now, locale);
  const stopIn: CockpitCell = {
    label: t(locale, "c.stopIn"),
    value: upper(arriving || minutesUntil(next.expected, now) <= 0 ? t(locale, "g.now") : waitText(next.expected, now, locale)),
    ...(wake ? { alert: true } : {}),
  };
  return {
    title: words.title,
    clock: hhmm(now),
    headline: upper(next.cancelled ? t(locale, "g.cancelled") : short(next, 26)),
    direction: wake ? upper(t(locale, "c.exitNext")) : `${upper(t(locale, "c.exit"))} · ${upper(exit)}`,
    cells: [
      stopIn,
      { label: t(locale, "c.left"), value: String(Math.max(1, stops.length - nextIndex)) },
      { label: t(locale, "c.line"), value: upper(words.line) },
      { label: t(locale, "c.goal"), value: upper(short(last, 14)) },
      { label: t(locale, "c.arrive"), value: hhmm(last.expected) },
      { label: t(locale, "c.basis"), value: upper(basis) },
    ],
    hint: words.hint,
  };
}

let remembered: { key: string; composed: ComposedTiles } | null = null;

/** The four tiles of the ride cockpit; the same words and the same map are composed once. */
export function composeRideTiles(model: ChromeModel, frame: RideMapFrame, backend: TextBackend): ComposedTiles {
  const { map } = frame;
  const key = JSON.stringify([model, map.view, map.routeKey, map.nextIndex, map.estimated, backend.name]);
  if (remembered && remembered.key === key) return remembered.composed;
  const whole = createFrame();
  blit(whole, renderRideMap(map, backend), 0, 0);
  drawChrome(whole, model, backend);
  const parts = tiles(whole);
  const composed: ComposedTiles = { tiles: parts, keys: parts.map(frameKey) };
  remembered = { key, composed };
  return composed;
}
