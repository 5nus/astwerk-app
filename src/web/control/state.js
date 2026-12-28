// What the parts of the control center share: what the server sent, what
// somebody opened or typed, and small pieces of the page. The first two belong
// to a project and outlive every new drawing.
import { $, $$, S, html } from "../core.js";
import { here } from "../parts.js";

/** Draws the open section again. */
export const repaint = () => { if (S.view === "control" && S.data) here.control?.render($("#view")); };
const mine = (name) => `${S.data.generation}:${S.data.project.id}:${name}`;

const slots = new Map();
/** Reuse the last value during a refresh unless it needs a fresh result.
 * Every request owns a distinct slot, even when a key comes back (A → B → A).
 * With no loader, only read the matching slot. */
export function slot(name, key, load, { fresh = false } = {}) {
  const id = mine(name), before = slots.get(id);
  if (before && before.key === key) return before;
  if (!load) return {};
  const own = fresh ? { key } : { ...before, key };
  slots.set(id, own);
  load().then((value) => ({ value, error: null }), (error) => ({ error })).then((answer) => {
    if (slots.get(id) === own && own.key === key) { Object.assign(own, answer); repaint(); }
  });
  return own;
}
/** The next drawing asks again for one of them, or for all that failed. */
export function ask(name) { for (const [id, own] of slots) if (name ? id === mine(name) : own.error) own.key = null; }

const folds = new Map(), fields = new Map(), nameOf = (el) => el.id || `${el.name}:${el.value}`;
/** A part that opens and stays as somebody left it. */
export const fold = (name, summary, body, classes = "", first = false) => html`<details class="${classes}" data-key="${name}" data-keep="${name}" ${(folds.get(mine(name)) ?? first) && "open"}><summary>${summary}</summary>${body}</details>`;
document.addEventListener("click", ({ target }) => {
  const el = target.closest("summary")?.parentElement;
  if (el?.dataset.keep) folds.set(mine(el.dataset.keep), !el.open);
}, true);
/** A dependent choice can keep one draft per client. Saving the form clears them together. */
export function typed(name, stored, client) {
  const draft = fields.get(mine(name));
  return (client ? draft?.[client] : draft) ?? stored;
}
/** The fields in `el` show again what is stored. */
export const forget = (el) => { for (const field of $$("input, select, textarea", el)) fields.delete(mine(nameOf(field))); };
document.addEventListener("input", ({ target: el }) => {
  if (!el.closest(".pr-panel")) return;
  const box = el.type === "checkbox", key = mine(nameOf(el)), client = el.dataset.client;
  fields.set(key, client ? { ...fields.get(key), [client]: el.value } : box ? el.checked : el.value);
  // What was typed is what the page shows; only then does a later drawing see that a stored value differs.
  if (!box && !el.matches("select")) el.defaultValue = el.value;
}, true);

export const joined = (...facts) => facts.filter(Boolean).join(" · ");
export const facts = (...list) => html`<span class="cc-facts">${joined(...list)}</span>`;
export const count = (n) => html` <span class="cc-count">${n}</span>`;
/** `data`: the data attributes that say what the action is about. */
export const button = (act, label, data = {}, classes = "btn small", more = "") =>
  html`<button type="button" class="${classes}" data-act="${act}" ${Object.entries(data).map(([name, value]) => html`data-${name}="${value}" `)}${more}>${label}</button>`;
/** An entry in a list. */
export const row = ({ id, title }, act, sign, more) => html`<li data-key="${id}">${button(act, html`${sign}<span class="cc-row-title">${title}</span>${more}`, { id }, "cc-row")}</li>`;
