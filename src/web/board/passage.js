// The way into a topic and back out of it. Both maps are parts of one world:
// the inner one lies inside the card of its topic. Going in, the camera flies
// towards that card until it is the core of the new map; going out plays the
// same film backwards. All that is seen depends on the depth `u` alone, 0 for
// the outer map at rest and 1 for the inner one, so nothing can jump.
import { $, $$ } from "../core.js";

const SPAN = 580, SIDEWAYS = 420;
/** The inner map never gets smaller than this: Firefox paints all threads anew for every bit of canvas that comes into view. */
const LEAST = .66;

const smooth = (u, from, to) => { const t = Math.min(1, Math.max(0, (u - from) / (to - from))); return t * t * (3 - 2 * t); };
const middle = ({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 });

// ── Where a map is drawn ────────────────────────────────────

const REST = { x: 0, y: 0, scale: 1, opacity: 1 };
/** Scales a map so that its point `own` lies on `at`. */
const carry = (scale, own, at, opacity) => ({ x: at.x - own.x * scale, y: at.y - own.y * scale, scale, opacity });
/** Draws a map there, on top of `from`: what a passage that was broken off has left on it. */
function place({ style }, { x, y, scale, opacity }, from = REST) {
  style.translate = `${(x + scale * from.x).toFixed(2)}px ${(y + scale * from.y).toFixed(2)}px`;
  style.scale = (scale * from.scale).toFixed(5);
  style.opacity = (opacity * from.opacity).toFixed(3);
}
function placed({ style: { translate, scale, opacity } }) {
  const [x = 0, y = 0] = translate.split(" ").map((v) => parseFloat(v) || 0);
  return { x, y, scale: parseFloat(scale) || 1, opacity: opacity === "" ? 1 : Number(opacity) };
}

// ── What is on the screen ───────────────────────────────────

/** A topic as it is seen: its box, where the letters of its title really are, and a copy of that title. */
function face(head, origin) {
  const title = $(".mn-title", head), whole = title.getBoundingClientRect(), style = getComputedStyle(title), range = document.createRange(), copy = document.createElement("div");
  range.selectNodeContents(title);
  // What the title leaves out lies below it.
  const found = [...range.getClientRects()].filter(({ width, bottom }) => width && bottom <= whole.bottom + 2), lines = found.length ? found : [whole];
  const edge = (most, name) => Math[most](...lines.map((line) => line[name])), left = edge("min", "left"), top = edge("min", "top"), width = edge("max", "right") - left;
  const ink = middle({ left, top, width, height: edge("max", "bottom") - top }), box = head.getBoundingClientRect();
  // `offsetWidth` would round. The copy keeps the layout of the original, so its letters and lines stay the same; it is only scaled, about the middle of its letters.
  const factor = whole.width / parseFloat(style.width) || 1, x = (ink.x - whole.left) / factor, y = (ink.y - whole.top) / factor;
  copy.textContent = title.textContent;
  copy.style.cssText = `left:${-x}px;top:${-y}px;transform-origin:${x}px ${y}px;width:${style.width};font-size:${style.fontSize};font-weight:${style.fontWeight};text-align:${style.textAlign};letter-spacing:${style.letterSpacing}`;
  return { head, copy, factor, width, lines: new Set(lines.map((line) => Math.round(line.top))).size, size: parseFloat(style.fontSize) * factor,
    box: { left: box.left - origin.left, top: box.top - origin.top, width: box.width, height: box.height }, ink: { x: ink.x - origin.left, y: ink.y - origin.top } };
}

/** The cards of the inner map come out of the core with their threads, those beside it first. What a passage broken off has reached is never taken back. */
function unfolding(world) {
  const threads = new Map($$(".map-content > .medges > .medge", world).map((el) => [el.dataset.id, el]));
  const cards = $$(".map-content > :is(.mnode:not(.nucleus), .mleaf)", world).flatMap((el) => {
    const thread = threads.get(el.dataset.id), end = thread && $(".nerve", thread).getAttribute("d").match(/(-?[\d.]+) (-?[\d.]+)$/);
    return end ? { el, thread, x: Number(end[1]), y: Number(end[2]), least: Number(el.dataset.out ?? 1) } : [];
  });
  const most = Math.max(1, ...cards.map(({ y }) => Math.abs(y)));
  const show = ({ el, thread, x, y }, p) => {
    const reach = .4 + .6 * p, whole = p === 1;
    // A thread is drawn about the core. Scaled down it lies behind it, and its end is where its card joins.
    thread.style.transform = whole ? "" : `scale(${reach.toFixed(3)})`;
    el.style.transform = whole ? "" : `translate(${(x * (reach - 1)).toFixed(1)}px,${(y * (reach - 1)).toFixed(1)}px) scale(${(.7 + .3 * p).toFixed(3)})`;
    el.style.opacity = whole ? "" : Math.min(1, p * 1.5).toFixed(2);
  };
  return {
    draw(u) {
      for (const card of cards) {
        const later = .2 * Math.abs(card.y) / most, p = Math.min(card.least, smooth(u, .24 + later, .8 + later));
        card.el.dataset.out = p.toFixed(3);
        show(card, p);
      }
    },
    clear() { for (const card of cards) { delete card.el.dataset.out; show(card, 1); } },
  };
}

/** Landing, the topic sends one soft ring of light outwards. */
function land(stage, { left, top, width, height }, core) {
  const ring = document.createElement("div"), gone = () => ring.remove();
  ring.className = "landing-ring";
  ring.style.cssText = `--h:${$(".nucleus", stage).style.getPropertyValue("--h")};left:${left}px;top:${top}px;width:${width}px;height:${height}px;border-radius:${core ? "50%" : `${height / 2}px`}`;
  stage.append(ring);
  ring.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: .8, transform: "scale(1)", offset: .18 }, { opacity: 0, transform: `scale(${core ? "1.55" : "1.12, 1.4"})` }],
    { id: "pulse", duration: 900, delay: SPAN - 130, easing: "cubic-bezier(.2,.6,.3,1)", fill: "both" }).finished.then(gone, gone);
}

// ── The film ────────────────────────────────────────────────

/**
 * Plays the way from the stage `old` to the new `stage` below it. `from` and `to` are the heads of the topic both maps show; without them the
 * way leads sideways. The new map is at its place from the start and only drawn elsewhere, on top of whatever the camera does meanwhile.
 * Returns what ends the way at once; `true` leaves the new map where it is, because another way begins there.
 *
 * The frames are drawn here and not by the compositor. For an animation it would paint both maps at their largest scale first, which takes
 * Firefox more than a second in a wide window.
 */
export function pass({ old, stage, from, to, into = false, speed = 0, done }) {
  const origin = stage.getBoundingClientRect(), [leaving, coming] = [old, stage].map((el) => $(".world", el)), base = placed(leaving), titles = document.createElement("div");
  let span = SIDEWAYS, rooms = [], cards, draw;
  for (const el of [old, stage]) el.classList.add("passing");
  if (from && to) {
    const [a, b] = [from, to].map((head) => face(head, origin)), [card, core] = into ? [a, b] : [b, a], [outer, inner] = into ? [leaving, coming] : [coming, leaving];
    // The inner map is k times smaller where it lies in the outer one, about the one point that rests on the screen all the way.
    const k = Math.min(3.4, Math.max(1.5, core.box.height / card.box.height)), mid = middle(card.box), hub = middle(core.box);
    const still = { x: (k * mid.x - hub.x) / (k - 1), y: (k * mid.y - hub.y) / (k - 1) };
    // The title stays readable all the way. Where its lines break anew one copy hands over to the other; over several levels the card bears another name, and one gives way first.
    const grown = card.lines === core.lines ? core.width / card.width : core.size / card.size, [fade, rise] = card.copy.textContent === core.copy.textContent ? [[.42, .62], [.3, .5]] : [[.3, .48], [.46, .64]];
    span = SPAN;
    rooms = $$(":scope > .area:not(.map-area)", inner);
    cards = unfolding(inner);
    titles.className = "passing-title";
    titles.append(card.copy, core.copy);
    for (const { head } of [card, core]) head.classList.add("flown");
    old.after(titles);
    land(stage, b.box, into);
    draw = (t) => {
      // A zoom gesture hands over its speed.
      const way = speed * (t - 2 * t * t + t ** 3) + t * t * (3 - 2 * t), u = into ? way : 1 - way, w = smooth(u, 0, 1);
      const topic = { x: still.x + (mid.x - still.x) * k ** u, y: still.y + (mid.y - still.y) * k ** u };
      const far = carry(k ** u, mid, topic, 1 - smooth(u, .2, .7)), near = carry(Math.min(k, 1 / LEAST) ** (u - 1), hub, topic, smooth(u, .16, .62));
      place(outer, far, into ? base : REST);
      place(inner, near, into ? REST : base);
      for (const room of rooms) room.style.opacity = smooth(u, .78, 1);
      cards.draw(u);
      const [x, y] = ["x", "y"].map((axis) => (topic[axis] + (1 - w) * (card.ink[axis] - mid[axis]) * far.scale + w * (core.ink[axis] - hub[axis]) * near.scale).toFixed(2));
      const title = ({ copy, factor }, scale, opacity) => { copy.style.transform = `translate(${x}px,${y}px) scale(${(factor * scale).toFixed(4)})`; copy.style.opacity = opacity; };
      title(card, grown ** u, 1 - smooth(u, ...fade));
      title(core, grown ** (u - 1), smooth(u, ...rise));
    };
  } else {
    // The two topics share no place: a step up and down again about the middle.
    const c = { x: origin.width / 2, y: origin.height / 2 };
    draw = (t) => {
      place(leaving, carry(.9 ** smooth(t, 0, .6), c, c, 1 - smooth(t, .08, .62)), base);
      place(coming, carry(.9 ** (1 - smooth(t, .25, 1)), c, c, smooth(t, .22, .76)));
    };
  }
  const finish = (hold) => {
    cancelAnimationFrame(frame);
    old.remove();
    titles.remove();
    stage.classList.remove("passing");
    for (const head of $$(".flown", stage)) head.classList.remove("flown");
    for (const room of rooms) room.style.opacity = "";
    if (hold) return;
    Object.assign(coming.style, { translate: "", scale: "", opacity: "" });
    if (into) cards?.clear();
  };
  // The clock starts with the first frame on the screen, not with building the map, so no part of the way is left out.
  let start, frame = requestAnimationFrame(function tick(now) {
    const t = Math.min(1, (now - (start ??= now)) / span);
    if (t === 1) { finish(); return done(); }
    draw(t);
    frame = requestAnimationFrame(tick);
  });
  draw(0);
  return finish;
}
