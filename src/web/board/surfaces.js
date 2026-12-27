// The map and the rooms beside it on one canvas, before any optical growth.
// The map keeps the space of its largest size, a room has a fixed size and
// scrolls inside. So no camera frame has to measure or to look for collisions.
import { TASK_ROW, extent, zoneAround } from "./geometry.js";

/** The least space between two frames, and between the map and a room. */
export const CLEARANCE = 240;
const MARGIN = 960;
/** The map is drawn this much larger than its own units. A saved arrangement holds the factor on top of that. */
export const MAP_SCALE = 4;
/** The first arrangements were saved in units this much larger. */
const FORMER = 6.3;
/** Places from a pointer are fractions. */
const SLACK = 1e-7;

const finite = (place) => Number.isFinite(place?.x) && Number.isFinite(place?.y);
const within = (value, least, most) => Math.max(least, Math.min(most, value));

/** Puts an area somewhere: `box` is its surface, `zone` the frame around it. */
export function moveSurface(surface, { x, y }) {
  const box = { left: x, top: y, right: x + surface.width, bottom: y + surface.height };
  Object.assign(surface, { x, y, box, zone: zoneAround(box) });
}

/**
 * The shortest way for a frame to be clear of all the others. It ends either level with where it began or flush with one
 * of them, so these are the only columns to look at; in each the frame leaves what it lies on upwards or downwards.
 */
function wayOut(frame, others) {
  const reach = CLEARANCE - SLACK, beside = (o, dx) => frame.right + dx + reach <= o.left || frame.left + dx >= o.right + reach;
  let best = { dx: 0, dy: 0 }, least = Infinity;
  if (others.every((o) => beside(o, 0) || frame.bottom + reach <= o.top || frame.top >= o.bottom + reach)) return best;
  for (const dx of [0, ...others.flatMap((o) => [o.left - CLEARANCE - frame.right, o.right + CLEARANCE - frame.left])]) {
    const spans = others.filter((o) => !beside(o, dx)).map((o) => [o.top - CLEARANCE - frame.bottom, o.bottom + CLEARANCE - frame.top]).sort(([a], [b]) => a - b);
    // The span about 0, joined with all that reach into it.
    let low = 0, high = -Infinity;
    for (const [from, to] of spans) {
      if (from < high) high = Math.max(high, to);
      else if (from < 0) [low, high] = [from, to];
      else break;
    }
    const dy = high <= 0 ? 0 : high < -low ? high : low, way = Math.hypot(dx, dy);
    if (way < least) [best, least] = [{ dx, dy }, way];
  }
  return best;
}

/** The free place closest to (x, y). Beside the map nothing lies on any other side than the rooms do; the map itself gives way to them. */
export function freePosition(surface, x, y, areas) {
  const [map, ...rooms] = areas, others = rooms.filter(({ key }) => key !== surface.key).map(({ zone }) => zone);
  const { width, height } = surface, frame = zoneAround({ left: x, top: y, right: x + width, bottom: y + height });
  if (surface.key === "map") {
    return map.stacked ? { x, y: y + Math.min(0, ...others.map((o) => o.top - frame.bottom - MARGIN)) } : { x: x + Math.min(0, ...others.map((o) => o.left - frame.right - MARGIN)), y };
  }
  const side = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }, end = map.stacked ? "bottom" : "right";
  const { dx, dy } = wayOut(frame, [...others, { ...side, [end]: map.zone[end] + MARGIN - CLEARANCE }]);
  return { x: x + dx, y: y + dy };
}

/** The size an area takes when it is asked for this one. The map is only ever scaled as a whole. */
export function dimensions(surface, width, height) {
  if (surface.key === "map") {
    const { naturalWidth, naturalHeight } = surface, dx = (width - surface.width) / naturalWidth, dy = (height - surface.height) / naturalHeight;
    const scale = within(surface.scale + (Math.abs(dx) >= Math.abs(dy) ? dx : dy), .65 * MAP_SCALE, 4 * MAP_SCALE);
    return { scale, width: naturalWidth * scale, height: naturalHeight * scale };
  }
  const size = (asked, least, now) => (Number.isFinite(asked) ? within(Math.round(asked), least, 3600) : now);
  return { width: size(width, surface.minWidth, surface.width), height: size(height, surface.minHeight, surface.height) };
}

/** Where somebody put a room, in today's units. */
function chosen(room, place, legacy) {
  if (!finite(place)) return null;
  const { x, y, version } = place;
  if (version === 2) return place;
  // The first version kept the corner that faces the map. A to-do list dragged on its own kept its lower right one, or, close to the map, its place in the units of the map.
  if (!legacy) return { x: x / FORMER - (place.right ? room.width : 0), y: y / FORMER - (place.bottom ? room.tall : 0) };
  const { width, height, near } = legacy;
  if (Math.abs(x + width / 2) < near.x * FORMER + width / 2 && Math.abs(y + height / 2) < near.y * FORMER + height / 2) return place;
  return { x: (x + width) / FORMER - room.width, y: (y + height) / FORMER - room.tall };
}

/** What the to-do list makes of its own memory: whether it is folded, whether somebody has put it somewhere, and its size. */
function todoSurface(room, saved, reveal, { portrait, tasks }, company) {
  const pinned = finite(saved) && (saved.pinned ?? (portrait || saved.x !== -148 || saved.y !== 162));
  const legacy = portrait ? { width: 356, height: 600, near: { x: 350, y: 610 } } : { width: !company && tasks.length ? 1500 : 1000, height: 728, near: { x: 900, y: 450 } };
  Object.assign(room, { pinned, legacy, closed: !reveal && (saved?.closed ?? !tasks.length), height: 160 + (portrait ? 15 : company ? 24 : 19) * TASK_ROW,
    width: portrait ? 1040 : company && !(pinned && saved.version !== 2) ? 2420 : 2000 });
}

/**
 * Lays the rooms beside the map; the same objects then serve drawing, gestures and the camera. `places` is the arrangement by
 * key, `saved` what the to-do list remembers of itself, and `reveal` unfolds it.
 */
export function arrange(map, rooms, { places = {}, saved = null, reveal = false } = {}) {
  const { portrait } = map, company = rooms.some(({ key }) => key !== "todo" && key !== "temp");
  for (const room of rooms) {
    const place = places[room.key];
    if (room.key === "todo") todoSurface(room, saved, reveal, map, company);
    Object.assign(room, { minWidth: portrait ? 360 : 720, minHeight: portrait ? 480 : 540 });
    Object.assign(room, dimensions(room, (room.pinned ? saved.width : null) ?? place?.width, place?.height));
    room.tall = room.height;
    if (room.closed) room.height = 64;
    room.preferred = chosen(room, room.pinned ? saved : place, room.pinned && room.legacy);
    room.standardWidth = room.width;
    room.stackedWidth = room.preferred || place?.width ? room.width : Math.min(room.width, 1760);
  }
  const field = extent(map, 1), at = finite(places.map) ? places.map : { x: 0, y: 0 }, factor = places.map?.scale;
  field.left = Math.min(field.left, -200);
  field.right = Math.max(field.right, 200);
  const scale = MAP_SCALE * (Number.isFinite(factor) ? within(factor, .65, 4) : map.points.size > 1 ? (portrait ? 2.65 : 2.9) : 1);
  const naturalWidth = field.right - field.left, naturalHeight = field.bottom - field.top, height = naturalHeight * scale;
  const centre = { key: "map", field, naturalWidth, naturalHeight, scale, dx: at.x, dy: at.y, width: naturalWidth * scale, height, tall: height };
  moveSurface(centre, { x: at.x + field.left * scale, y: at.y + field.top * scale });
  map.areas = [centre, ...rooms];
  placeWorkspaces(map, portrait);
  return map.areas;
}

/** From four rooms on they lie in a diamond: how far along each is, and on which side of the line. */
const DIAMOND = [[0, 0], [1, -1], [1, 1], [2, 0], [2, -1], [2, 1]];

/**
 * Finds a place for every room: to the right of the map, or below it in a narrow window (`stacked`), and closer to one
 * line in a very low one (`shallow`). The objects stay the same, so a resize keeps search, focus, choice and scroll positions.
 */
export function placeWorkspaces(map, stacked, shallow = false) {
  const [centre, ...rooms] = map.areas, free = new Set(rooms), placed = [centre], put = (room, x, y) => {
    moveSurface(room, freePosition(room, x, y, placed));
    placed.push(room);
    free.delete(room);
  };
  Object.assign(map, { stacked, shallow });
  centre.stacked = stacked;
  for (const room of rooms) room.width = stacked ? room.stackedWidth : room.standardWidth;
  // A place from the other orientation, or on a side where no room lies any more, does not count.
  for (const room of rooms) {
    const at = room.preferred;
    if (at && (stacked ? at.y > centre.zone.bottom : at.x > centre.zone.right)) put(room, at.x, at.y);
  }
  // The centres keep their places when the to-do list is folded.
  const width = Math.max(...rooms.map((room) => room.width)), height = Math.max(map.portrait ? 1120 : 1696, ...rooms.map((room) => room.tall));
  const start = centre.zone[stacked ? "bottom" : "right"] + (map.portrait ? 1650 : 3200);
  const [pitch, spread] = stacked ? [height + 420, width * .8] : shallow ? [width * 2.9, height * .82] : [width + 880, height * 1.35];
  rooms.forEach((room, i) => {
    if (!free.has(room)) return;
    const [step, side] = (rooms.length < 4 ? null : DIAMOND[i]) ?? [i, 0], along = start + (stacked ? height : width) / 2 + step * pitch, across = side * spread;
    const [x, y] = stacked ? [centre.dx + across, along] : [along, centre.dy + across];
    put(room, x - room.width / 2, y - room.height / 2 + 54);
  });
}
