// The outline of a longer text, above it: built from its headings, a click
// goes to the section, and the one in view is marked. Short texts get none.
// And where a line of the source stands, in the formatted text or in a field.
import { scoped, stored } from "./config.js";
import { $, fill, html } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { headingsOf, outlineTree, worthOutline } from "./markdown.js";
import { moves } from "./ui.js";

const OPEN = scoped("astwerk:outline-open");
const branch = (nodes, depth = 0) => html`<ol>${nodes.map(({ line, text, children }) => html`<li><button type="button" class="eo-item" data-line="${line}" style="--lv:${depth}">${text}</button>${children.length > 0 && branch(children, depth + 1)}</li>`)}</ol>`;

/** Headings are in document order. During an edit the outline can briefly include missing lines. */
export function headingAt(headings, topOf, y) {
  let low = 0, high = headings.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2), top = topOf(headings[mid]);
    if (top === null) return headings.findLast(el => { const at = topOf(el); return at !== null && at <= y; });
    if (top <= y) low = mid + 1; else high = mid;
  }
  return headings[low - 1];
}

/**
 * Puts the outline of `source` into `slot`. `target(line)` says where that line stands inside the scroller, or null;
 * `keepFocus()` whether somebody writes, whom a click must not take out of the text. Returns { update(text), refresh() }.
 */
export function mountOutline(slot, { source, scroller, target, onJump, keepFocus }) {
  if (!slot) return null;
  const nav = Object.assign(document.createElement("details"), { className: "ed-outline", open: !!stored.read(OPEN) });
  const covered = () => (getComputedStyle(nav).position === "sticky" ? nav.offsetHeight : 0) + 10;
  let headings = [], current, frame = 0;
  function refresh() {
    if (!headings.length || !nav.isConnected) return;
    const y = scroller.scrollTop + covered() + 4, last = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
    // At the very end the last section is the one being read.
    const at = headingAt(headings, ({ line }) => target(line), last ? Infinity : y);
    if (at === current) return;
    current = at;
    const before = $(".eo-item.on", nav), next = at && $(`.eo-item[data-line="${at.line}"]`, nav);
    before?.classList.remove("on");
    before?.removeAttribute("aria-current");
    next?.classList.add("on");
    next?.setAttribute("aria-current", "location");
    $(".eo-current", nav).textContent = at?.text ?? "";
  }
  function update(text) {
    current = undefined;
    headings = headingsOf(text);
    if (!worthOutline(headings, text.length)) return nav.remove();
    fill(nav, html`<summary>${icon("menu", 14)}<span class="eo-title">${t("Outline")}</span><span class="eo-current"></span>${icon("down", 14)}</summary>
      <div class="eo-tree" role="navigation" aria-label="${t("Document outline")}">${branch(outlineTree(headings))}</div>`);
    if (!nav.isConnected) slot.append(nav);
    refresh();
  }
  nav.addEventListener("toggle", () => stored.write(OPEN, Number(nav.open)));
  nav.addEventListener("mousedown", (e) => { if (keepFocus?.()) e.preventDefault(); });
  nav.addEventListener("click", ({ target: el }) => {
    const button = el.closest(".eo-item"), line = Number(button?.dataset.line), top = button ? target(line) : null;
    if (top === null) return;
    scroller.scrollTo({ top: Math.max(0, top - covered()), behavior: moves() ? "smooth" : "auto" });
    onJump?.(line);
  });
  scroller.addEventListener("scroll", () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(refresh); }, { passive: true });
  update(source);
  return { update, refresh };
}

const topIn = (el, scroller) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
/** Where the heading from a line of the source stands in the formatted text. */
export const blockTop = (doc, scroller) => (line) => {
  const el = $(`:scope > :is(h1,h2,h3,h4,h5,h6)[data-l="${line}"]`, doc);
  return el ? topIn(el, scroller) : null;
};

const TYPE = `font-family font-size font-weight font-style font-stretch font-kerning font-optical-sizing font-feature-settings font-variation-settings font-variant-numeric font-variant-ligatures
  letter-spacing line-height tab-size padding border box-sizing`.split(/\s+/);
let mirror = null;
/** The height the beginning of a text takes in a field, with the space above it. It is measured in an element that looks like the field. */
export function textHeight(area, text) {
  const style = getComputedStyle(area), px = (name) => parseFloat(style.getPropertyValue(name));
  if (!text) return px("padding-top");
  mirror ??= document.body.appendChild(Object.assign(document.createElement("div"), { ariaHidden: "true" }));
  // Without motion everything has a transition of an instant, which would keep the size from before for this measurement.
  mirror.style.cssText = `transition: none; position: absolute; visibility: hidden; left: -9999px; top: 0; white-space: pre-wrap; overflow-wrap: break-word; width: ${area.clientWidth}px`;
  // One by one: the shorthand `font` is empty as soon as kerning or optical sizes are set.
  for (const name of TYPE) mirror.style.setProperty(name, style.getPropertyValue(name));
  mirror.textContent = text;
  const height = mirror.scrollHeight - px("padding-bottom") - px("border-bottom-width");
  mirror.textContent = "";
  return height;
}
/** Where a line of the source stands in a field that grows with its text. Scrolling measures nothing again. */
export function textareaTop(area, scroller) {
  let measured = null, tops = new Map();
  return (line) => {
    if (area.hidden || !area.isConnected) return null;
    const now = `${area.clientWidth}\n${area.value}`;
    if (measured !== now) { measured = now; tops = new Map(); }
    if (!tops.has(line)) tops.set(line, textHeight(area, area.value.split("\n").slice(0, line).join("\n") + (line ? "\n" : "")));
    return topIn(area, scroller) + tops.get(line);
  };
}
