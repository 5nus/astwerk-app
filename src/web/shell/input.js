// Pointer, keyboard, clipboard and files for the whole window. A button with
// [data-act] runs its action wherever it stands; what a view does with its own
// pointers and keys stays in the view.
import { $, $$, ACTIONS, S, SCOPED, closeMenu, glide, go, guard, inDashboardTopic, isTopic, item, moves, publicView, t, toast, trail } from "../core.js";
import { closeEditor, everything, here, part, showInTree } from "../parts.js";
import { VIEWS } from "./header.js";

// Firefox names a field of a closed dialog as active until the next frame.
export const typing = () => $("#dialog").open || !!document.activeElement?.matches(":is(input:not([type=checkbox]), textarea, select):not(dialog:not([open]) *)");
/** Somebody is writing, dragging or choosing: nothing on the page changes by itself. */
export const busy = () => typing() || !$("#menu").hidden || !!$(".panning,.moving,.sprouting,.dropping,.project-dragging,.ol-row.dragging");

/** Where something new belongs: the topic somebody is in, null for the project level, "auto" if only its text can tell. */
export function contextTopic() {
  if (S.view === "tree") return S.cursor === null ? S.focus : trail(S.cursor).findLast(isTopic)?.id ?? null;
  if (S.view === "topic") return S.topic;
  return (SCOPED.includes(S.view) ? S.topic : S.view === "dashboard" ? here.dashboard?.dashboardTopic() : null) ?? "auto";
}

/** Runs the action of a button. One whose part has not loaded yet loads it. */
export async function act(el) {
  const name = el.dataset.act;
  if (!ACTIONS[name]) await (name === "open-beside" ? part("beside") : everything(true));
  return ACTIONS[name]?.(el);
}
const run = (name, dataset = {}) => act({ dataset: { act: name, ...dataset } });

// ── Pointer ─────────────────────────────────────────────────

// What is pressed counts. A card that still unfolds can slip from under the pointer before it is let go;
// the browser then sends the click to whatever surrounds both, and nothing would happen.
let pressed = null;
document.addEventListener("pointerdown", (e) => { pressed = { el: e.target.closest("button, a, summary, [data-act]"), x: e.clientX, y: e.clientY, at: e.timeStamp }; }, true);
document.addEventListener("click", (e) => {
  // Keys and scripts click without a pointer. A press that is pulled away or held for long is not meant.
  if (!e.detail) return;
  const { el, x, y, at } = pressed ?? {};
  pressed = null;
  if (!el?.getClientRects().length || el.matches(":disabled") || el.contains(e.target) || e.timeStamp - at > 500 || Math.hypot(e.clientX - x, e.clientY - y) > 5) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  // The same click with its modifier keys, only for what was pressed.
  el.dispatchEvent(new MouseEvent("click", e));
}, true);

// The choice in a row of options slides over, also when it is only drawn after saving.
document.addEventListener("click", (e) => {
  const seg = e.target.closest?.(".seg"), chosen = seg && $(".on", seg);
  if (!chosen || !moves()) return;
  const from = chosen.getBoundingClientRect(), was = chosen.textContent, at = $$(".seg").indexOf(seg), until = performance.now() + 1500;
  requestAnimationFrame(function look() {
    const now = $(".on", $$(".seg")[at] ?? seg);
    if (now && now.textContent !== was) glide(now, from);
    else if (performance.now() < until) requestAnimationFrame(look);
  });
}, true);

const copy = (text, done) => navigator.clipboard.writeText(text).then(done, () => { /* the browser refuses the clipboard */ });
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]"), dialog = $("#dialog"), inMenu = !!e.target.closest("#menu");
  if (!inMenu) closeMenu();
  if (el) {
    if (dialog.open && !dialog.contains(el)) return;
    e.preventDefault();
    if (dialog.open && el.dataset.act === "capture") dialog.close("cancel");
    // Focus goes back to the button of the menu first, so a dialog returns it there.
    if (inMenu) closeMenu(true);
    guard(act)(el);
    return;
  }
  const link = e.target.closest("a[data-copy]"), sample = e.target.closest("pre.copy");
  if (link) copy(link.dataset.copy);
  if (sample) copy(sample.textContent, () => toast(t("Copied to clipboard")));
});

// ── Files and text from outside ─────────────────────────────

let receiving = null;
/** Where dropped files go: { temporary } or { card, parent }. */
function destination({ target }) {
  if (target.closest("#stage .temp-area")) return { temporary: true };
  const card = target.closest("#stage [data-target]"), library = target.closest("#stage .library");
  const parent = card ? Number(card.dataset.target) || null : library ? Number(library.dataset.parent) || null : target.closest("#editor") && S.open ? item(S.open).parent : contextTopic();
  return { card, parent };
}
function clearDrop() {
  receiving?.classList.remove("receiving");
  receiving = null;
  document.body.classList.remove("dropping");
}
const holdsFiles = (e) => e.dataTransfer?.types.includes("Files");
const accept = async (files, { temporary, parent }) => (temporary ? (await part("temporary")).temporaryFiles(files) : (await part("add")).upload(files, parent));
document.addEventListener("dragover", (e) => {
  if (!holdsFiles(e)) return;
  e.preventDefault();
  if (!S.data || $("#dialog").open) return;
  const { temporary, card, parent } = destination(e);
  if (card !== receiving) clearDrop();
  receiving = card ?? null;
  card?.classList.add("receiving");
  document.body.classList.add("dropping");
  $("#drop-hint").textContent = temporary ? t("Save temporarily") : parent === "auto" ? t("Automatic filing") : t("File in “{title}”", { title: item(parent)?.title ?? S.data.project.name });
});
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) clearDrop(); });
document.addEventListener("drop", (e) => {
  clearDrop();
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  const input = e.target.closest(".cap-files")?.querySelector("input");
  if (input) {
    input.files = e.dataTransfer.files;
    input.dispatchEvent(new Event("change"));
  } else if (S.data && !$("#dialog").open) guard(accept)([...e.dataTransfer.files], destination(e));
});
document.addEventListener("paste", (e) => {
  if (publicView || !S.data || typing()) return;
  // In the temporary area, what is pasted stays temporary.
  const temporary = S.view === "tree" && $("#stage")?.dataset.room === "temp", files = [...e.clipboardData.files], text = e.clipboardData.getData("text/plain");
  if (!files.length && !text.trim()) return;
  e.preventDefault();
  if (files.length) guard(accept)(files, { temporary, parent: contextTopic() });
  else guard(async () => (temporary ? (await part("temporary")).addTemporaryDialog(text) : (await part("add")).importText(text)))();
});

// ── Keyboard ────────────────────────────────────────────────

/** The arrows move within the switch of the views and the choices of the settings. */
function alongOptions(e) {
  const el = document.activeElement;
  if (!el?.matches(".switch [role=tab], .preferences .seg [role=radio]")) return false;
  const options = $$("button", el.parentElement), at = options.indexOf(el);
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: options.length - 1, ...(el.matches("[role=radio]") && { ArrowDown: at + 1, ArrowUp: at - 1 }) }[e.key];
  if (next === undefined) return false;
  const button = options[(next + options.length) % options.length];
  button.focus();
  button.click();
  return true;
}
/** Escape closes one thing at a time, from the innermost outwards. */
function escape(e) {
  const { classList } = document.body, wide = $(".viewer.wide [data-vw=wide]");
  if (wide) return wide.click();
  if (classList.contains("side-open")) return classList.remove("side-open");
  if (!$("#menu").hidden) return closeMenu(true);
  if (document.activeElement?.id === "search" || $("#search-pop")?.hidden === false) {
    // Browsers empty the field themselves, and Firefox reports that as typing, which opens the search again.
    e.preventDefault();
    return here.search?.leave();
  }
  // Written Markdown turns back into formatted text first, then the entry closes.
  if (S.open !== null && document.activeElement?.id === "ed-body" && here.editor.stopWriting()) return;
  if (S.open !== null && (!typing() || document.activeElement.closest("#editor"))) return closeEditor();
  if (classList.contains("immersive")) run("board-focus");
  if (!S.data || e.defaultPrevented || e.repeat) return;
  if (S.view === "tree") run("leave-workspace");
  else if (inDashboardTopic() && !typing()) run("topic-back");
}
async function find() {
  if (!S.data) return (await part("commands")).openPalette();
  if (document.body.classList.contains("immersive")) await run("board-focus");
  $("#search")?.focus();
  $("#search")?.select();
}

export function listen(toggleSide) {
  document.addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase(), plain = !e.ctrlKey && !e.metaKey && !e.altKey, up = e.altKey && e.key === "ArrowUp";
    if (plain && alongOptions(e)) return e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && key === "k") { e.preventDefault(); return find(); }
    if (e.key === "Escape" && !$("#dialog").open) return escape(e);
    if (typing() || !(plain || up)) return;
    const view = /^[1-4]$/.test(key) && VIEWS()[key - 1][0], write = S.open !== null && $("#editor [data-act=file-write]");
    const command = S.data && view ? () => go(view, view === "tree" ? (S.view === "tree" ? S.focus : S.lastFocus) : view === "control" && S.view === "control" ? S.section : null)
      : S.data && up && S.view === "tree" ? () => showInTree(item(contextTopic())?.parent ?? null)
      : S.data && up && S.view === "topic" ? () => run("topic-back")
      : publicView || up ? null
      : key === "?" ? () => run("help")
      : !S.data ? null
      : key === "e" && write ? () => run("file-write")
      : key === "e" && S.open !== null && $("#ed-doc") ? () => here.editor.startWriting()
      : key === "n" ? () => run("new")
      : key === "s" ? toggleSide : null;
    if (!command) return;
    e.preventDefault();
    guard(command)();
  });
}
