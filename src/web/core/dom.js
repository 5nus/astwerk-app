// The page and its markup. `html` escapes every value it is given, so what
// people wrote is only ever shown. `draw` changes only what differs: focus,
// scroll positions and running movements stay with the elements that stay.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** Text that may go into the page as markup. */
export class Markup extends String {}
export const raw = (text) => new Markup(text);

/** Lists are joined, `false`, `null` and `undefined` are nothing, markup stays, everything else is text. */
export function put(value) {
  if (Array.isArray(value)) return value.map(put).join("");
  if (value instanceof Markup) return value.toString();
  return value === false || value === null || value === undefined ? "" : esc(value);
}

const SPELLED = /(?:aria-\w+|data-[\w-]+|draggable)="$/;
/** html`<b class="${on && "on"}" title="${title}" aria-pressed="${on}">${text}</b>`: aria-, data- and draggable spell a boolean out. */
export const html = (strings, ...values) => raw(strings.reduce((out, part, k) => {
  const value = values[k - 1];
  return out + (typeof value === "boolean" && SPELLED.test(strings[k - 1]) ? value : put(value)) + part;
}));

const drawn = new WeakMap(), folded = new WeakMap();

/** Keeps in mind what the markup itself says about parts that open. */
const note = (root) => { for (const each of $$("details", root)) folded.set(each, each.open); };

/** Replaces the content of an element; everything in it is new. */
export function fill(el, markup) {
  drawn.delete(el);
  el.innerHTML = markup;
  note(el);
}

/** Brings the content of an element to this markup. Returns whether anything had to change. */
export function draw(el, markup) {
  const text = String(markup);
  if (drawn.get(el) === text) return false;
  const next = document.createElement("template");
  next.innerHTML = text;
  note(next.content);
  children(el, next.content);
  drawn.set(el, text);
  return true;
}
// Somebody changed a control: the next drawing decides again what it shows. A place drawn on its own stays one.
globalThis.document?.addEventListener("change", (e) => { for (let el = e.target; el; el = el.parentElement) if (drawn.has(el)) drawn.set(el, null); }, true);

/** What an element is recognised by when it moves among its siblings. */
const keyOf = (node) => (node.nodeType !== 1 ? "" : node.id || node.dataset.key || (node.dataset.id ? `${node.localName}.${node.classList[0]}:${node.dataset.act ?? ""}:${node.dataset.id}` : ""));

function children(el, next) {
  const known = new Map();
  for (const child of el.children) { const key = keyOf(child); if (key && !known.has(key)) known.set(key, child); }
  let at = el.firstChild;
  for (const node of [...next.childNodes]) {
    const key = keyOf(node), old = key ? known.get(key) : at;
    if (!old || old.nodeName !== node.nodeName || keyOf(old) !== key) { el.insertBefore(node, at); continue; }
    known.delete(key);
    if (old === at) at = at.nextSibling;
    else el.insertBefore(old, at);
    patch(old, node);
  }
  // A notice lying in an open dialog (ui.js) is a guest there: whoever draws the dialog does not know it.
  while (at) { const rest = at.nextSibling; if (!at.popover) at.remove(); at = rest; }
}

function patch(old, node) {
  if (old.nodeType !== 1) { if (old.data !== node.data) old.data = node.data; return; }
  const field = old.matches("input, textarea") && old.defaultValue !== node.defaultValue;
  // What somebody opened or closed stays so until the markup says something new about it.
  const own = folded.has(node) && folded.get(old) === folded.get(node) && "open";
  if (folded.has(node)) folded.set(old, folded.get(node));
  for (const { name } of [...old.attributes]) if (name !== own && !node.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of node.attributes) if (name !== own && old.getAttribute(name) !== value) old.setAttribute(name, value);
  // What is typed stays until the stored value behind it changes.
  if (field) old.value = old.defaultValue = node.defaultValue;
  if (old.matches("textarea")) return;
  if (old.matches("input")) { old.checked = node.checked; return; }
  // A place that is drawn on its own keeps what was drawn there.
  if (!node.firstChild && drawn.has(old)) return;
  // Asked first: an option that is new here moves over and takes the choice with it.
  const { value } = node;
  children(old, node);
  if (old.matches("select")) old.value = value;
}
