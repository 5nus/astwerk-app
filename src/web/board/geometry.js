// The mind map in numbers: one centre, what lies around it, and how far each
// piece may grow when the map is seen from afar. Nothing here knows the zoom,
// so zooming never lays anything out again.
import { taskIndex } from "../core/task-index.js";

/** A topic, and the round core in the middle. */
export const WIDTH = 260, CORE = 202;
/** An entry keeps the place of its preview card, seen only from close by. The entry itself is a line of the height PILL in its middle. */
export const LEAF_W = 320, LEAF_H = 116, PILL = 56;
/** A row of the to-do list. */
export const TASK_ROW = 64;
/** The largest scale of the camera. */
export const LIMIT = 2.4;

const RIM = CORE / 2 - 3;
/** What a family with topics in it gains in free space. */
const LOOSE = 1.15;

// ── The tree behind the map ─────────────────────────────────

/**
 * Every topic with its subtopics and entries. An entry belongs to the nearest topic above it, even if a document
 * or a task lies in between. This changes with the project, not with the place somebody looks at.
 */
export function indexHierarchy(kids, assigned = new Map()) {
  const nodes = new Map(), parents = new Map(), tasks = [];
  const topic = (id, up) => {
    const node = { id, up, children: [], entries: [], pending: 0, count: 0, open: 0 };
    nodes.set(id, node);
    return node;
  };
  const root = topic(null), stack = [{ list: kids(null), at: 0, node: root }];
  while (stack.length) {
    const frame = stack.at(-1), { node, list } = frame;
    if (frame.at === list.length) { stack.pop(); continue; }
    const entry = list[frame.at++], { id, kind, review } = entry;
    if (review && kind !== "task") node.pending++;
    let next = node;
    if (kind === "topic") {
      next = topic(id, node.id);
      node.children.push(next);
    } else {
      parents.set(id, node.id);
      if (kind === "task") tasks.push(entry);
      else { node.entries.push(id); node.count++; }
    }
    const children = kids(id);
    if (children.length) stack.push({ list: children, at: 0, node: next });
  }
  for (const node of [...nodes.values()].reverse()) {
    if (node === root) continue;
    const parent = nodes.get(node.up);
    parent.pending += node.pending;
    parent.count += node.count;
  }
  if (tasks.length) {
    // Include the nearest topic even for a task below a note. Links can add other branches.
    const of = id => [...new Set(assigned.get(id)).add(parents.get(id))].filter(topic => topic != null);
    const { progress } = taskIndex(tasks, { children: Map.groupBy(nodes.values(), node => node.up), of });
    for (const [id, [done, total, pending]] of progress) {
      const node = nodes.get(id);
      if (node) { node.open = total - done; node.pending += pending; }
    }
  }
  return { nodes, parents, tasks: tasks.map(task => task.id).sort((a, b) => a - b) };
}

// ── The map ─────────────────────────────────────────────────

const nothing = () => ({ left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
function include(box, { left, right, top, bottom }) {
  box.left = Math.min(box.left, left);
  box.right = Math.max(box.right, right);
  box.top = Math.min(box.top, top);
  box.bottom = Math.max(box.bottom, bottom);
}

/**
 * Lays out one centre at (0, 0): the project, or the topic somebody went into. Around it lie its subtopics, closed,
 * and then its own entries, at most `size` at a time. `focus` determines the centre. The `anchor` keeps a
 * particular card on the page even when it is a folded topic, or the page has room for more cards now.
 */
export function layout(kids, focus = null, portrait = false, pages = new Map(), size = 12, hierarchy = indexHierarchy(kids), anchor = focus) {
  const { nodes, parents, tasks } = hierarchy, core = nodes.get(focus) ?? nodes.get(parents.get(focus)) ?? nodes.get(null), center = core.id;
  const around = [...core.children, ...core.entries.map((id) => ({ id, leaf: true }))], count = Math.ceil(around.length / size);
  const chosen = around.findIndex(({ id }) => id === anchor);
  const page = chosen < 0 ? Math.min(pages.get(center) ?? 0, Math.max(0, count - 1)) : Math.floor(chosen / size);
  const shown = around.slice(page * size, (page + 1) * size);
  const header = portrait ? 70 : 80, heightOf = ({ leaf }) => (leaf ? LEAF_H : header);
  const cards = [], leaves = [], points = new Map(), bounds = nothing();

  function put(node, x, y, side) {
    const { id, leaf } = node, nucleus = !side, height = nucleus ? CORE : heightOf(node), top = y - height / 2, end = y + height / 2;
    // Threads of a tall map leave the core sideways and need room there.
    const width = leaf ? LEAF_W : nucleus && portrait && around.length ? 390 : WIDTH;
    const point = { id, x, y, parent: nucleus ? node.up ?? null : center, side, vertical: portrait && !nucleus, ...(leaf ? { row: true, leaf, w: LEAF_W } : { nucleus }) };
    points.set(id, point);
    if (leaf) leaves.push({ ...point, top, end });
    else cards.push({ ...node, ...point, header: height, top, end, closed: !nucleus });
    include(bounds, { left: x - width / 2, right: x + width / 2, top, bottom: end });
  }

  put(core, 0, 0, 0);
  if (count > 1) cards[0].pager = { page, pages: count };

  // Only the free span from the rim is stretched, never a node. Entries alone lie closer together.
  const loose = shown.some(({ leaf }) => !leaf) ? LOOSE : 1, away = (distance) => CORE / 2 + (distance - CORE / 2) * loose;
  if (portrait) {
    // One column, taking turns below and above the core.
    const reach = { 1: CORE / 2 + 44, [-1]: CORE / 2 + 44 };
    shown.forEach((node, j) => {
      const side = j % 2 ? -1 : 1, height = heightOf(node);
      put(node, side * 28, side * away(reach[side] + height / 2), side);
      reach[side] += height + 30;
    });
  } else for (const side of [1, -1]) {
    // Taking turns right and left. Each side is a column about the core, bent into an ellipse, so the family surrounds it evenly.
    const column = shown.filter((_, j) => (j % 2 ? -1 : 1) === side), n = column.length;
    const wide = 44 + Math.max(0, 90 - n * 12), tight = 20 + Math.max(0, 40 - n * 6);
    const above = (j) => {
      const [a, b] = [column[j - 1], column[j]];
      if (!a) return 0;
      return a.leaf && b.leaf ? tight : wide + (loose - 1) * (wide + (heightOf(a) + heightOf(b)) / 2);
    };
    const total = column.reduce((sum, node, j) => sum + heightOf(node) + above(j), 0), bend = total / 2 + 150 * loose;
    let top = -total / 2;
    column.forEach((node, j) => {
      top += above(j);
      const height = heightOf(node), y = top + height / 2, out = 40 + (CORE / 2 + 170) * Math.sqrt(Math.max(0, 1 - (y / bend) ** 2));
      put(node, side * ((node.leaf ? LEAF_W : WIDTH) / 2 + away(out)), y, side);
      top += height;
    });
  }
  return { cards, leaves, points, bounds, order: [...points.keys()], portrait, center, anchor: (around[chosen] ?? shown[0])?.id, tasks, full: fullSizes(points, portrait, header) };
}

/**
 * How large everything becomes when the map is seen from far away. The narrowest place decides for all topics, so
 * they stay alike. Boxes that are apart at this size are apart at every size on the way there.
 */
function fullSizes(points, portrait, header) {
  let topic = portrait ? 1.3 : 1.7;
  for (const side of [1, -1]) {
    const column = [...points.values()].filter((p) => p.side === side).sort((a, b) => a.y - b.y);
    column.slice(1).forEach((p, j) => {
      const above = column[j], room = p.y - above.y - (portrait ? 8 : 18);
      // An entry only takes what is left beside it: it stays within its own place.
      if (!p.leaf && !above.leaf) topic = Math.min(topic, room / header);
      else if (!p.leaf || !above.leaf) topic = Math.min(topic, (room - LEAF_H / 2) / (header / 2));
    });
  }
  return { topic, header, width: portrait ? 440 : 470, leaf: portrait ? 1.25 : 1.8, core: portrait ? 1.25 : 1.6 };
}

/** The box of a node, `far` between 0 (its normal size) and 1 (its full size). The edge its thread holds never moves. */
export function frameOf({ full }, { x, y, side, leaf, nucleus }, far) {
  const grown = (most) => 1 + (most - 1) * far;
  if (nucleus) {
    const size = CORE * grown(full.core);
    return { left: x - size / 2, top: y - size / 2, width: size, height: size };
  }
  const base = leaf ? LEAF_W : WIDTH, scale = grown(leaf ? full.leaf : full.topic), edge = x - side * base / 2;
  const width = (leaf ? base : base + (full.width / full.topic - base) * far) * scale, height = (leaf ? PILL : full.header) * scale;
  return { left: side > 0 ? edge : edge - width, top: y - height / 2, width, height };
}

/** What the map covers at `far`. */
export function extent(map, far) {
  const box = { ...map.bounds };
  for (const point of map.points.values()) {
    const { left, top, width, height } = frameOf(map, point, far);
    include(box, { left, right: left + width, top, bottom: top + height });
  }
  return box;
}

/** The frame around an area, with room for its name above. */
export const zoneAround = ({ left, right, top, bottom }) => ({ left: left - 24, right: right + 24, top: top - 132, bottom: bottom + 24 });

/** What to show of a topic. The centre and the entries around it stand for the whole map. */
export function branchBounds({ cards, center, bounds }, id) {
  const card = id !== center && cards.find((c) => c.id === id);
  return card ? { left: card.x - WIDTH / 2, right: card.x + WIDTH / 2, top: card.top, bottom: card.end } : bounds;
}

// ── Threads ─────────────────────────────────────────────────

/** The four points of the curve from the core to a node: thread, fibres and the light on them all follow it. The arms to the rooms bring their own. */
export function vein(from, to) {
  if (to.curve) return to.curve;
  const { side, y, vertical } = to, dy = y - from.y, end = to.x - side * ((to.w ?? WIDTH) / 2 - 2);
  if (vertical) {
    const bearing = .26 + .64 * Math.min(1, 180 / Math.abs(dy)), start = from.y + side * RIM * Math.sin(bearing);
    // This branch grows upwards by itself. Its bend takes half of the extra space, or it would leave a narrow window.
    const reach = (128 + Math.min(77, (Math.abs(dy) - 100) * .32)) * (to.leaf ? 1 : 1 + (LOOSE - 1) / 2);
    return [{ x: from.x - side * RIM * Math.cos(bearing), y: start }, { x: from.x - side * reach, y: start + side * 45 }, { x: from.x - side * (reach + 22), y }, { x: end, y }];
  }
  const angle = Math.atan2(dy, 218), x = from.x + side * (RIM * Math.cos(angle)), start = from.y + RIM * Math.sin(angle), span = end - x;
  const sway = Math.sign(dy || (to.id % 2 ? 1 : -1)) * Math.min(15, Math.abs(span) * .083);
  return [{ x, y: start }, { x: x + span * .48, y: start + (y - start) * .18 + sway }, { x: end - span * .44, y: y - sway * .68 }, { x: end, y }];
}

/** The same curve as a path; `strand` leads it past the middle, first on one side and then on the other. */
export function connector(from, to, strand = 0) {
  const [a, b, c, d] = vein(from, to).map(({ x, y }, k) => {
    const off = strand * [0, 1, -.75, 0][k], [across, along] = to.vertical ? [x + off, y] : [x, y + off];
    return `${+across.toFixed(2)} ${+along.toFixed(2)}`;
  });
  return `M${a}C${b} ${c} ${d}`;
}

// ── Views ───────────────────────────────────────────────────

/** A view is the place in the middle of the window and one scale. This is the way from a to b at progress u: a single zoom towards one point that rests on the screen, never a swing. */
export function between(a, b, u) {
  if (u >= 1) return { x: b.x, y: b.y, z: b.z };
  const z = a.z * (b.z / a.z) ** u, level = Math.abs(Math.log(b.z / a.z)) < 1e-4, v = level ? u : (1 / a.z - 1 / z) / (1 / a.z - 1 / b.z);
  return { x: a.x + (b.x - a.x) * v, y: a.y + (b.y - a.y) * v, z };
}

/** The view that shows all of `bounds`, at most at the scale `most`. */
export function fit({ left, right, top, bottom }, w, h, most = 1.12) {
  const [beside, above] = w <= 640 ? [32, 72] : [80, 96];
  return { x: (left + right) / 2, y: (top + bottom) / 2, z: Math.min(most, Math.max(100, w - beside) / (right - left), Math.max(100, h - above) / (bottom - top)) };
}

/** The view that brings a node into the window by the shortest way, or into its middle, large enough to read. */
export function target({ x, y, z: scale }, point, w, h, center = false) {
  const z = Math.min(Math.max(scale, .9), Math.max(.6, (w - 48) / WIDTH));
  const step = (way, room) => (center ? way : Math.sign(way) * Math.max(0, Math.abs(way) - Math.max(0, room)));
  return { x: x + step(point.x - x, (w / 2 - 22) / z - WIDTH / 2), y: y + step(point.y - y, (h / 2 - 74) / z - 58), z };
}
