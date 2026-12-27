// Shows a document slide by slide over the whole window, and puts a document or
// its slides on paper. Printing is also the way to a PDF: every browser offers it.
import { $, $$, ACTIONS, draw, fill, gather, guard, html, icon, inside, item, markdown, raw, t, withoutTitle } from "../core.js";
import { withoutBasis } from "../../shared/basis.mjs";
import { isDeck, slidesOf } from "./slides.js";

export const canPrint = ({ file, body }) => !file && !!body.trim();
export const canShow = ({ kind, file, title, body }) => kind === "document" && !file && slidesOf(title, body).length > 2;
/** The way in for a text that was written as slides. */
export const deckStrip = ({ id, file, body }) => !file && isDeck(body) && html`<button type="button" class="btn small deck" data-act="present" data-id="${id}">${icon("expand", 14)} ${t("Present")}</button>`;

/** Text on slides, paper and cards. References in it are words: whoever presents or learns clicks to go on, not to leave. */
export const words = (entry, text) => raw(String(markdown(text, inside(entry))).replaceAll("<button ", "<button disabled "));
const slide = (entry) => ({ title, text, cover }, at) => html`<article class="slide${cover && " cover"}" data-key="${at}"><div class="md">${title ? html`<h1>${title}</h1>` : words(entry, text)}</div></article>`;

/** Text that does not fit gets smaller, on screen down to half, where it starts to scroll; paper cannot. */
function fit(el, least = 0.5) {
  const text = el.firstElementChild, edge = 2 * parseFloat(getComputedStyle(el).paddingTop) - 1;
  for (let size = 1; ; size -= 0.06) {
    el.style.setProperty("--fit", size.toFixed(2));
    if (size <= least || text.scrollHeight <= el.clientHeight - edge) return;
  }
}

// ── On screen ───────────────────────────────────────────────

const STEPS = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, " ": 1, Enter: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Backspace: -1, Home: -Infinity, End: Infinity };

function present(entry) {
  const slides = slidesOf(entry.title, entry.body), last = slides.length - 1, spoken = slides.some(({ notes }) => notes), opener = document.activeElement;
  const show = Object.assign(document.createElement("dialog"), { className: "show", ariaLabel: t("Presentation: {title}", entry) });
  let at = 0, notes = false, resting, touched;

  const refit = () => fit($(".slide", show));
  function look() {
    draw(show, html`<div class="show-stage" aria-live="polite">${slide(entry)(slides[at], at)}</div>
      <div class="show-notes md" ${!notes && "hidden"}>${slides[at].notes ? words(entry, slides[at].notes) : html`<p class="muted">${t("No notes on this slide.")}</p>`}</div>
      <div class="show-bar" role="toolbar" aria-label="${t("Presentation")}">
        <button type="button" data-go="-1" title="${t("Back (←)")}" aria-label="${t("Previous slide")}" ${!at && "disabled"}>${icon("chevron", 17)}</button><span class="show-at">${at + 1} / ${last + 1}</span>
        <button type="button" data-go="1" title="${t("Next (→)")}" aria-label="${t("Next slide")}" ${at === last && "disabled"}>${icon("chevron", 17)}</button><i></i>
        ${spoken && html`<button type="button" data-do="notes" aria-pressed="${notes}" title="${t("Notes (N)")}">${icon("note", 15)} ${t("Notes")}</button>`}
        ${document.fullscreenEnabled && html`<button type="button" data-do="full" title="${t("Full screen (F)")}">${icon("expand", 15)} ${t("Full screen")}</button>`}
        <button type="button" data-do="print" title="${t("Print slides or save as PDF")}">${icon("download", 15)} PDF</button>
        <button type="button" data-do="close" title="${t("End session (Esc)")}" aria-label="${t("Finish")}">${icon("x", 17)}</button></div>
      <div class="show-line" aria-hidden="true"><i style="width:${(at / last) * 100}%"></i></div>`);
    refit();
    // A button that goes out on the first or last slide would take the keyboard with it.
    if (document.activeElement.matches(":disabled")) show.focus();
  }
  const turn = (by) => { const next = Math.max(0, Math.min(last, at + by)); if (next !== at) { at = next; look(); } };
  const does = {
    notes: () => { notes = spoken && !notes; look(); },
    // The browser refuses to fill the screen with a dialog. The page can, and carries it along.
    full: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}),
    print: guard(() => print(slides.map(slide(entry)), entry.title, "slides")),
    close: () => show.close(),
  };
  /** The bar goes away while nobody moves the pointer, so only the slide is left. */
  const wake = () => {
    clearTimeout(resting);
    show.classList.remove("quiet");
    resting = setTimeout(() => show.classList.toggle("quiet", !$(".show-bar :focus-visible", show)), 2600);
  };
  show.addEventListener("pointermove", wake);
  show.addEventListener("click", (e) => {
    const { go, do: what } = e.target.closest("button")?.dataset ?? {};
    if (go) turn(Number(go));
    else if (what) does[what]();
    else if (!e.target.closest("a, .show-notes, .show-bar") && !String(getSelection()).trim()) turn(e.clientX < innerWidth / 3 ? -1 : 1);
  });
  show.addEventListener("keydown", (e) => {
    e.stopPropagation();
    const what = { n: "notes", f: "full" }[e.key.toLowerCase()], by = STEPS[e.key];
    // Space and Enter press what is focused.
    if (e.ctrlKey || e.metaKey || e.altKey || !(what || by) || ([" ", "Enter"].includes(e.key) && e.target.closest("button, a"))) return;
    e.preventDefault();
    if (what) does[what](); else turn(by);
  });
  show.addEventListener("touchstart", ({ touches }) => { touched = touches.length === 1 && touches[0]; }, { passive: true });
  show.addEventListener("touchend", (e) => {
    const [{ clientX, clientY }] = e.changedTouches, way = touched ? clientX - touched.clientX : 0;
    if (Math.abs(way) <= Math.max(50, Math.abs(clientY - touched.clientY))) return;
    e.preventDefault();
    turn(way < 0 ? 1 : -1);
  });
  // A picture takes its place only once it is loaded.
  show.addEventListener("load", refit, true);
  const size = new ResizeObserver(refit);
  show.addEventListener("close", () => {
    clearTimeout(resting);
    size.disconnect();
    if (document.fullscreenElement) document.exitFullscreen();
    show.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  });
  document.body.append(show);
  show.showModal();
  look();
  show.focus();
  size.observe($(".show-stage", show));
  wake();
}

// ── On paper ────────────────────────────────────────────────

let clear = () => {};
/** Puts markup alone on paper; the page itself stays as it is. */
async function print(markup, title, kind) {
  clear();
  const root = document.documentElement, before = document.title, sheet = Object.assign(document.createElement("div"), { id: "print", className: `${kind} measuring` });
  fill(sheet, html`${markup}`);
  document.body.append(sheet);
  clear = () => { sheet.remove(); root.classList.remove("printing"); document.title = before; clear = () => {}; };
  // Pictures that are still on their way would be missing.
  await Promise.race([Promise.allSettled($$("img", sheet).map((image) => image.decode())), new Promise((late) => setTimeout(late, 4000))]);
  // Sizes can only be taken from something laid out, so the slides are, out of sight.
  for (const each of $$(".slide", sheet)) fit(each, 0.2);
  sheet.classList.remove("measuring");
  root.classList.add("printing");
  // Browsers offer the title of the page as the name of the file.
  document.title = title;
  addEventListener("afterprint", () => clear(), { once: true });
  window.print();
}
const printText = (entry) => print(html`<div class="md"><h1>${entry.title}</h1>${words(entry, withoutTitle({ ...entry, body: withoutBasis(entry.body) }))}</div>`, entry.title, "text");

/** Runs with the entry of a button, once everything its text refers to is known. */
const withEntry = (run) => guard(async ({ dataset: { id } }) => { const entry = item(id); await gather([entry.body]); return run(entry); });
Object.assign(ACTIONS, { present: withEntry(present), "print-text": withEntry(printText) });
