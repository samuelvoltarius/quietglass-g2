import { createFrame, type Frame } from "../screen/frame";
import { fillCircle } from "../screen/draw";
import type { TextBackend } from "../screen/text";
import { MAP_H, MAP_W, mapProjector, markerFor } from "./camera";
import { MAP_LEVELS, drawMapMarks, drawTargetOrEdge, drawWalker, stroke, thin } from "./draw";
import { splitRide, type RideMapInput } from "./ride";

/**
 * Draws the map of a bus ride into the same 288 x 254 frame as the walking map:
 * the way ahead thick and bright, the way behind thin and dim, the stops as
 * dots, the next one as the ring of the walking map (or an arrow at the edge),
 * the last one as the destination's square, the passenger as the chevron. An
 * arrow placed by the timetable instead of GPS is dimmed.
 */

const BEHIND_LEVEL = 5;
const PASSED_STOP_LEVEL = 6;
const STOP_LEVEL = 12;
const ESTIMATED_LEVEL = 9;
/** Dots closer than this would merge into a blob: the first one stays. */
const MIN_DOT_GAP = 9;

export function drawRideMap(frame: Frame, input: RideMapInput, backend: TextBackend): void {
  const { view, path, nextIndex } = input;
  const toPixel = mapProjector(view);
  const marker = markerFor(view.bearing);
  const { behind, ahead } = splitRide(path, nextIndex, view.user);

  const passed = thin(behind.map(toPixel), 3);
  for (let i = 1; i < passed.length; i += 1) stroke(frame, passed[i - 1]!, passed[i]!, BEHIND_LEVEL, 2);
  const route = thin(ahead.map(toPixel), 2);
  for (let i = 1; i < route.length; i += 1) stroke(frame, route[i - 1]!, route[i]!, 0, 9);
  for (let i = 1; i < route.length; i += 1) stroke(frame, route[i - 1]!, route[i]!, MAP_LEVELS.route, 4);

  const last = path.stopAt.length - 1;
  const places = path.stopAt.map((index) => toPixel(path.points[index]!));
  let lastDot: { x: number; y: number } | null = null;
  places.forEach((place, index) => {
    if (index === nextIndex || index === last) return;
    if (place.x < 0 || place.y < 0 || place.x >= MAP_W || place.y >= MAP_H) return;
    if (lastDot && Math.hypot(place.x - lastDot.x, place.y - lastDot.y) < MIN_DOT_GAP) return;
    lastDot = place;
    const x = Math.round(place.x); const y = Math.round(place.y);
    fillCircle(frame, x, y, 6, 0);
    fillCircle(frame, x, y, 4, index < nextIndex ? PASSED_STOP_LEVEL : STOP_LEVEL);
  });

  const end = places[last]!;
  if (last !== nextIndex && end.x >= 14 && end.x <= MAP_W - 14 && end.y >= 14 && end.y <= MAP_H - 14) {
    drawTargetOrEdge(frame, marker, end, "goal");
  }
  drawTargetOrEdge(frame, marker, places[nextIndex]!, nextIndex === last ? "goal" : "stop");
  drawWalker(frame, marker, view.bearing !== null, input.estimated ? ESTIMATED_LEVEL : MAP_LEVELS.mark);
  drawMapMarks(frame, view, backend);
}

let remembered: { key: string; frame: Frame } | null = null;

/** The map as a frame; the same input is drawn once. */
export function renderRideMap(input: RideMapInput, backend: TextBackend): Frame {
  const key = JSON.stringify([input.view, input.routeKey, input.nextIndex, input.estimated, backend.name]);
  if (remembered && remembered.key === key) return remembered.frame;
  const frame = createFrame(MAP_W, MAP_H);
  drawRideMap(frame, input, backend);
  remembered = { key, frame };
  return frame;
}
