// What the search offers besides entries: the actions and places that menus and
// keys already know, found by name. A command runs the action of its button.
// On a page without a project the same commands stand in a dialog of their own.
import { fold } from "../../shared/lexical.mjs";
import { $, $$, S, draw, go, html, isPinned, isTopic, integrations, item, openDialog, splitView, t } from "../core.js";
import { act } from "./input.js";
import { commandRow } from "./search.js";

/** Commands as { label, icon, run, words, keys, hint }; `words` are what people type for it besides the label, in either language. */
function commands() {
  const list = [], add = (label, icon, run, words = "", more = {}) => list.push({ label, icon, words, ...more, run: typeof run === "function" ? run : () => act({ dataset: run }) });
  const fresh = (kind) => ({ act: "new", kind });
  if (S.data) {
    // The entry or topic the person is looking at.
    const current = item(S.open ?? (S.view === "topic" ? S.topic : null));
    if (current) {
      const { id, title, kind } = current;
      add(isPinned(id) ? t("“{title}” — unpin", { title }) : t("“{title}” — pin", { title }), "pin", { act: "pin", id }, "lesezeichen merken favorit bookmark");
      if (kind === "task") add(t("“{title}” — assign topics", { title }), "topic", { act: "task-topics", id }, "link task topic aufgabe thema verknüpfen");
      if (!isTopic(current) && splitView.matches) add(t("Open “{title}” alongside", { title }), "columns", { act: "open-beside", id }, "split view nebeneinander vergleichen");
    }
    add(t("New note"), "note", fresh("note"), "create write anlegen schreiben erstellen", { keys: "N" });
    add(t("New task"), "task", fresh("task"), "create todo anlegen erstellen");
    add(t("New source"), "source", fresh("source"), "create link anlegen erstellen");
    add(t("New document"), "document", fresh("document"), "create add anlegen erstellen");
    add(t("New topic"), "topic", fresh("topic"), "create folder anlegen erstellen ordner");
    add("Whiteboard", "tree", () => go("tree"), "mindmap map switch view ansicht wechseln", { keys: "1" });
    add("Dashboard", "dashboard", () => go("dashboard"), "overview switch list view übersicht liste ansicht wechseln", { keys: "2" });
    add(t("Contents"), "outline", () => go("contents"), "table cards timeline tabelle karten zeitleiste", { keys: "4" });
    add(t("Control Center"), "compass", () => go("control"), "vision ansicht wechseln", { keys: "3" });
    add(t("Scratchpad"), "note", { act: "scratchpad" }, "notepad ideas notizblock ideen");
    add(t("Import files or text"), "upload", { act: "capture" }, "upload paste import hochladen einfügen");
    add(t("Check duplicates"), "search", { act: "duplicates" }, "duplicate merge doppelt zusammenführen");
    add(t("Check the outline"), "topic", () => go("control", "review"), "structure topics tidy up arrange struktur themen ordnen aufräumen gliederung");
    add(t("Rename project"), "edit", { act: "rename-project" });
    add(t("Export project"), "download", { act: "export-project" }, "backup download sichern herunterladen");
  }
  add(t("New project"), "plus", { act: "new-project" }, "create add anlegen erstellen");
  add(t("Toggle sidebar"), "side", { act: "toggle-side" }, "projects projekte", { keys: "S" });
  add(t("Settings"), "settings", () => go("settings"), "design light dark backup hell dunkel sicherung update");
  if (integrations) add(t("Your AI"), "plug", () => go("integrations"), "ai connect ki chatgpt claude verbinden mcp");
  add(t("Trash"), "trash", () => go("trash"), "restore deleted entries gelöscht wiederherstellen");
  for (const { id, name } of S.projects) if (id !== S.data?.project.id) add(name, "folder", { act: "project", id }, "switch open project projekt öffnen wechseln", { hint: t("Project"), project: id });
  return list;
}

/** Commands that hold every typed word. `leading` says that a label starts with the query: then the command is meant, not a text. */
export function matchCommands(query) {
  const all = commands(), typed = fold(query.trim()), words = typed.split(/\s+/).filter(Boolean);
  if (!words.length) return { list: all, leading: false };
  const rank = ({ label }) => (fold(label).startsWith(typed) ? 0 : fold(label).includes(typed) ? 1 : 2);
  const list = all.filter(({ label, words: more }) => { const text = fold(`${label} ${more}`); return words.every((word) => text.includes(word)); }).sort((a, b) => rank(a) - rank(b));
  return { list, leading: list.length > 0 && !rank(list[0]) && typed.length > 1 };
}

export async function openPalette() {
  if ($("#dialog").open) return;
  const closed = openDialog(html`<h2>${t("Commands")}</h2>
    <input id="palette" type="search" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" aria-label="${t("Commands")}" placeholder="${t("Search…")}" autocomplete="off" autofocus>
    <div id="palette-list" class="palette-list" role="listbox" aria-label="${t("Commands")}"></div>
    <div class="actions"><button value="cancel" class="btn">${t("Close")}</button></div>`);
  const input = $("#palette"), list = $("#palette-list");
  let shown = [], at = 0;
  const mark = () => {
    $$(".sp-cmd", list).forEach((el, k) => { el.classList.toggle("on", k === at); el.setAttribute("aria-selected", String(k === at)); });
    const on = $(`#palette-${at}`, list);
    on?.scrollIntoView({ block: "nearest" });
    if (on) input.setAttribute("aria-activedescendant", on.id);
    else input.removeAttribute("aria-activedescendant");
  };
  const show = () => {
    shown = matchCommands(input.value.replace(/^\s*>/, "")).list;
    at = 0;
    draw(list, shown.length ? html`${shown.map((command, k) => html`<button type="button" id="palette-${k}" class="sp-cmd" role="option" tabindex="-1" data-k="${k}">${commandRow({ ...command, keys: "" }, 14)}`)}` : html`<p class="sp-none">${t("No matching command.")}</p>`);
    mark();
  };
  const choose = (k) => { if (shown[k]) $("#dialog").close(String(k)); };
  input.addEventListener("input", show);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); choose(at); }
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    if (shown.length) at = (at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length;
    mark();
  });
  list.addEventListener("click", ({ target }) => { const row = target.closest("[data-k]"); if (row) choose(row.dataset.k); });
  show();
  input.focus();
  const answer = await closed;
  if (/^\d+$/.test(answer)) shown[Number(answer)]?.run();
}
