// What lies over the page: notices, menus and dialogs. And how things move.
import { generation } from "./api.js";
import { publicView, scoped, stored } from "./config.js";
import { $, $$, draw, fill, html } from "./dom.js";
import { t } from "./i18n.js";
import { icon } from "./icons.js";
import { noteDefect } from "./problems.js";

/** Whether two editor sheets fit, even before either has been loaded. */
export const splitView = globalThis.matchMedia?.("(min-width: 1200px)");

// ── Movement ────────────────────────────────────────────────

const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)"), MOTION = scoped("astwerk:board-motion"), LIGHTS = scoped("astwerk:board-lights");
export const touchApp = !publicView && globalThis.matchMedia?.("(pointer: coarse)")?.matches;
/** The choices of the settings: "live" or "still" for the whole app, and "on" or "off" for the light on the map. */
export function motionChoice() {
  const choice = stored.get(MOTION);
  return choice === "still" || (touchApp && choice !== "live") ? "still" : "live";
}
export const lightChoice = () => (stored.get(LIGHTS) === "off" ? "off" : "on");
/** The rule for "still" concerns every element, so its mark is only there while it is needed. */
const reflect = () => { const { dataset } = document.documentElement; if (motionChoice() === "still") dataset.motion = "still"; else delete dataset.motion; };
/** The event astwerk:motion tells the map. */
const choose = (key) => (choice) => { stored.set(key, choice); reflect(); document.dispatchEvent(new Event("astwerk:motion")); };
export const setMotion = choose(MOTION), setLights = choose(LIGHTS);
if (globalThis.document) reflect();
/** Whether anything may move: the choice "still" and the system preference both say no. */
export const moves = () => !calm.matches && document.documentElement.dataset.motion !== "still";
/** The curve of the stylesheet for movements that start in code. */
export const SETTLE = "cubic-bezier(.22, .8, .2, 1)";
/** Lets something new arrive from below, like cloth laid down. */
export function arrive(el, { y = 10, ms = 320, delay = 0 } = {}) {
  if (el && moves()) el.animate([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "none" }], { duration: ms, delay, easing: SETTLE, fill: "backwards" });
}
/** The ground of something chosen slides over from the place it had before, a rectangle of the window. */
export function glide(el, from, pseudoElement = "::before", ms = 420) {
  const at = el?.getBoundingClientRect();
  if (!from?.width || !at?.width || !moves()) return;
  const inset = [from.top - at.top, at.right - from.right, at.bottom - from.bottom, from.left - at.left].map((v) => `${v}px`).join(" ");
  el.animate([{ inset }, { inset: "0px" }], { duration: ms, easing: SETTLE, pseudoElement });
}

// ── Notices ─────────────────────────────────────────────────

/** What an open dialog covers can be neither read nor reached: a notice then lies inside it, above its veil. */
function lift(el, dialog = $$("dialog:modal").at(-1)) {
  const place = dialog ?? document.body;
  if (el.parentElement === place) return;
  place.append(el);
  if (!dialog) return el.removeAttribute("popover");
  el.popover = "manual";
  el.showPopover();
  dialog.addEventListener("close", () => lift(el, null), { once: true });
}
let fading;
/** `kind` is "" or "error"; `action` { label, run } adds a button. */
export function toast(message, kind = "", action = null) {
  const el = $("#toast");
  lift(el);
  clearTimeout(fading);
  el.style.width = "";
  el.className = `show ${kind}`;
  fill(el, html`<span>${message}</span>${action && html`<button type="button">${action.label}</button>`}`);
  const dismiss = () => {
    clearTimeout(fading);
    // The words keep the shape they had until the cloth is gone; an invisible button is no longer reachable.
    el.style.width = `${el.offsetWidth}px`;
    $("button", el)?.remove();
    el.className = kind;
    fading = setTimeout(() => { el.className = el.style.width = ""; el.replaceChildren(); }, moves() ? 400 : 0);
  };
  if (action) $("button", el).onclick = () => { dismiss(); action.run(); };
  const wait = () => { clearTimeout(fading); fading = setTimeout(dismiss, action || kind === "error" ? 10_000 : 3500); };
  el.onfocusin = el.onpointerenter = () => clearTimeout(fading);
  el.onfocusout = el.onpointerleave = wait;
  wait();
}
/** The same function, with its failures shown as a notice. */
export const guard = (run) => async (...args) => { try { return await run(...args); } catch (error) { noteDefect(error); toast(error.message, "error"); } };

/** Being busy, empty or failed looks the same everywhere: what happened, why, and what can be done. */
export const loading = (label = t("Loading…")) => html`<div class="notice-state loading" role="status"><span class="notice-spin" aria-hidden="true"></span><span>${label}</span></div>`;
/** `retry` adds a button with data-retry, `href` a link, by default to the original file. */
export const notice = ({ tone = "info", title, detail = "", retry = false, href = "", label = t("Open original") }) => html`<div class="notice-state ${tone}" role="${tone === "error" ? "alert" : "status"}">
  <strong>${title}</strong>${detail && html`<span>${detail}</span>`}${(retry || href) && html`<span class="notice-acts">${retry && html`<button type="button" class="btn small" data-retry>${t("Try again")}</button>`}${
    href && html`<a class="btn small" href="${href}" target="_blank" rel="noopener">${label}</a>`}</span>`}</div>`;
/** A line at the foot of the page while something is fetched; returns what takes it away. */
export function waiting(label, delay = 300) {
  const line = document.createElement("div");
  line.className = "loading-line";
  const timer = setTimeout(() => { fill(line, loading(label)); document.body.append(line); }, delay);
  return () => { clearTimeout(timer); line.remove(); };
}

// ── Menu ────────────────────────────────────────────────────

let opener = null, menuViewport;
/**
 * A menu under `anchor`, or at `point` { x, y }. Entries: { label, icon, act, data, danger } or "-".
 * Choosing one runs its action like any other [data-act] button.
 */
export function popMenu(anchor, entries, point = null) {
  const menu = $("#menu");
  // A menu opened from an entry of a menu takes its place.
  if (menu.contains(anchor)) ({ anchor, point } = opener);
  if (!point && !menu.hidden && opener?.anchor === anchor) return closeMenu();
  closeMenu();
  opener = { anchor, point };
  draw(menu, html`${entries.map((entry) => (entry === "-" ? html`<hr>` : html`<button type="button" role="menuitem" class="${entry.danger ? "danger" : ""}" data-act="${entry.act}" ${
    Object.entries(entry.data ?? {}).map(([name, value]) => html`data-${name}="${value}" `)}>${entry.icon && icon(entry.icon, 15)}<span>${entry.label}</span></button>`))}`);
  anchor.setAttribute("aria-expanded", "true");
  menu.hidden = false;
  placeMenu();
  // In a split window the visual viewport can settle a frame after resize.
  // Leave the selected row mounted while its menu follows the button.
  menuViewport ??= new ResizeObserver(placeMenu);
  menuViewport.observe($("#app") ?? document.documentElement);
  $("button", menu)?.focus({ preventScroll: true });
}
function placeMenu() {
  const menu = $("#menu");
  if (menu.hidden || !opener) return;
  const { anchor, point } = opener, { offsetWidth: width, offsetHeight: height } = menu;
  const at = point ? { right: point.x + width, top: point.y, bottom: point.y } : anchor.getBoundingClientRect(), above = at.bottom + 6 + height > innerHeight;
  menu.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, at.right - width))}px`;
  // The anchor can be in transit or outside the window when the menu opens.
  const top = above ? at.top - height - 6 : at.bottom + 6;
  menu.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, top))}px`;
  // It unfolds from the button that opened it.
  menu.style.setProperty("--from", `${point ? 0 : 100}% ${above ? 100 : 0}%`);
  if (menu.contains(document.activeElement)) document.activeElement.scrollIntoView({ block: "nearest" });
}
/** Fitting the board can move a button after the viewport has settled. */
export function refitMenu(stage) {
  if (opener && !opener.point && stage.contains(opener.anchor)) placeMenu();
}
/** The portrait board can recreate a menu button or put it on another page. */
export function replaceMenuAnchor(action, next, missing) {
  if (!opener || opener.anchor.isConnected || opener.anchor.dataset.act !== action || $("#menu").hidden) return;
  if (!next) {
    closeMenu();
    missing?.();
    return;
  }
  opener.anchor = next;
  next.setAttribute("aria-expanded", "true");
  placeMenu();
}
export function closeMenu(restore = false) {
  const menu = $("#menu");
  if (menu.hidden) return;
  menuViewport?.disconnect();
  menu.hidden = true;
  opener?.anchor.setAttribute("aria-expanded", "false");
  if (restore) opener?.anchor.focus({ preventScroll: true });
  if (!restore) opener = null;
}
globalThis.document?.addEventListener("keydown", (e) => {
  const menu = $("#menu");
  if (!menu?.contains(e.target)) return;
  // Tab leaves the menu from where it was opened.
  if (e.key === "Tab") return closeMenu(true);
  const buttons = $$("button", menu), at = buttons.indexOf(document.activeElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: buttons.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  buttons[(next + buttons.length) % buttons.length].focus();
});

// ── Dialogs ─────────────────────────────────────────────────

/** Tells whoever waits for the last dialog how it was closed. */
let answer = () => {};
globalThis.addEventListener?.("beforeunload", (event) => {
  if ($("#dialog[open] form[data-dirty]")) event.preventDefault();
});
/**
 * Opens the dialog; resolves with the value of the button it was closed with. Its fields stay readable.
 * With `save(value)` it closes only once that has worked: a failure is said above the buttons, and everything
 * typed stays. An answer of `false` keeps it open without a word.
 */
export function openDialog(content, wide = false, save = null) {
  const dialog = $("#dialog");
  // The browser reports a closed dialog a little later, perhaps only when the next one is open.
  answer(dialog.returnValue);
  lift($("#toast"), null);
  dialog.className = wide ? "wide" : "";
  fill(dialog, html`<form method="dialog" class="dlg">${content}</form>`);
  const title = $("h2, h1", dialog), confirm = $(".actions .btn.primary", dialog);
  if (title) dialog.setAttribute("aria-labelledby", title.id ||= "dialog-heading");
  else dialog.removeAttribute("aria-labelledby");
  // Enter in a field or on a choice presses the first submit button of a form: "Cancel", or whatever else stands before
  // the ordinary way to confirm. With one, that is what Enter means. A destructive one never answers to Enter.
  if (confirm) for (const button of $$('button[value="cancel"]', dialog)) Object.assign(button, { type: "button", onclick: () => dialog.close("cancel") });
  dialog.firstElementChild.addEventListener("keydown", (e) => {
    const primary = $("button.primary", dialog);
    if (e.key !== "Enter" || e.isComposing || !primary || !e.target.matches("input:not([type=file])")) return;
    e.preventDefault();
    primary.click();
  });
  let saving = false;
  const fields = dialog.firstElementChild;
  if (generation !== undefined) fields.dataset.generation = generation;
  fields.addEventListener("input", (event) => {
    if (save && event.target.matches("textarea,input:not([type]),input[type=text],input[type=url]")) fields.dataset.dirty = "";
  });
  fields.addEventListener("reset", () => { fields.inert = false; delete fields.dataset.dirty; });
  dialog.oncancel = (event) => {
    if (saving || (!$("#diary-write", fields) && fields.hasAttribute("data-dirty") && !window.confirm(t("Discard draft") + "?"))) event.preventDefault();
  };
  if (save) $("form", dialog).addEventListener("submit", async (e) => {
    const form = e.target, { value } = e.submitter;
    if (value === "cancel") return;
    e.preventDefault();
    if (saving) return;
    saving = true;
    $(".error-box", form)?.remove();
    try {
      const result = save(value);
      if (result?.then) form.inert = true;
      if (await result !== false && form.isConnected) dialog.close(value);
    }
    catch (error) { $(".actions", form).insertAdjacentHTML("beforebegin", html`<p class="error-box" role="alert">${error.message}</p>`); }
    finally { saving = form.inert = false; }
  });
  dialog.returnValue = "";
  dialog.showModal();
  return new Promise((resolve) => {
    answer = resolve;
    dialog.onclose = () => { if (!dialog.open) resolve(dialog.returnValue); };
  });
}
/** The buttons at the foot of a dialog. `danger` marks a step that cannot be a habit. */
export const actions = (label, { danger = false, cancel = t("Cancel"), disabled = false } = {}) => html`<div class="actions"><button value="cancel" formnovalidate class="btn">${cancel}</button><button value="go" class="btn ${danger ? "danger-solid" : "primary"}" ${disabled && "disabled"}>${label}</button></div>`;
/** Asks with a heading, any content and two buttons; resolves whether it was confirmed. `save` as in openDialog. */
export const ask = async (title, content, confirm, { wide = false, save, ...buttons } = {}) => await openDialog(html`<h2>${title}</h2>${content}${actions(confirm, buttons)}`, wide, save) === "go";
