// What can be done with a topic and with the canvas: their menus, by button,
// right click or a resting finger, and the dialogs behind them.
import { $, ACTIONS, S, api, ask, assistantAvailable, besideTopic, deletionBasis, entriesIn, go, guard, html, insertItem, isPinned, isTopic, item, popMenu, publicView, reload, remove, saveAndReload, shiftTopic, subtree, t, tc, tn, toast } from "../core.js";
import { closeEditor, moveItem } from "../parts.js";
import { arrangeMenu, arranging } from "./arranging.js";
import { board, showInTree } from "./board.js";
import { inkEntries } from "./ink.js";

const entry = (label, icon, act, data) => ({ label, icon, act, data });
const menu = (anchor, entries, point) => popMenu(anchor, entries.flat().filter(Boolean), point);

/** What can be added at a topic, or to the project itself (null). */
export function addEntries(id) {
  const parent = id ?? "";
  return [entry(t("New note"), "note", "quick-note", { parent }), entry(t("New source"), "source", "quick-source", { parent }), entry(t("New document"), "document", "new", { kind: "document", parent }),
    entry(t("New task"), "task", "new", { kind: "task", parent }), entry(id ? t("New subtopic") : t("New topic"), "folderPlus", "new-topic", { parent }), entry(t("Import files or text …"), "upload", "capture", { parent })];
}
/** The way back out of the topic in the middle. */
function outward(id) {
  if (!board || id === null || Number(id) !== board.map.center) return [];
  const { name } = S.data.project, up = item(item(id).parent);
  return [entry(t("Back to “{title}”", { title: up?.title ?? name }), "back", "go-out"), up && entry(t("Back to “{title}”", { title: name }), "tree", "focus-root")];
}
export function topicMenu(anchor, id) {
  const data = { id }, shift = (step, label, icon) => besideTopic(id, step) && entry(label, icon, "topic-shift", { id, step });
  menu(anchor, [outward(id), entry(t("View contents"), "document", "topic-open", data), entry(t("Table, cards, timeline"), "outline", "contents-topic", data),
    entriesIn(id) > 0 && [entry(t("Create document…"), "document", "compose", data), entry(t("Learn"), "sparkle", "learn", data)], S.view === "topic" && entry(t("Show on the mind map"), "tree", "show-in-tree", data), "-",
    entry(isPinned(id) ? t("Unpin") : t("Pin"), "pin", "pin", data), entry(t("Links …"), "source", "manage-links", data), entry(t("Temporary workspace"), "clock", "temp-space-topic", data), entry(t("Version history"), "back", "versions", data), entry(t("Rename"), "edit", "topic-rename", data),
    entry(item(id).body ? t("Edit description") : t("Add description"), "note", "topic-describe", data), entry(t("Create subtopic"), "folderPlus", "new-topic", { parent: id }), entry(t("Move …"), "move", "item-move", data),
    shift(-1, t("Move up"), "up"), shift(1, t("Move down"), "down"), "-", { ...entry(t("Delete topic"), "trash", "topic-delete", { id, ...deletionBasis(id) }), danger: true }]);
}
/** The short menu of a node; the three dots lead to all of it. */
function nodeMenu(el, id, point) {
  const data = { id }, topic = isTopic(item(id));
  const first = !id ? [entry(t("New topic"), "folderPlus", "new-topic"), entry(t("Rename project"), "edit", "rename-project")]
    : topic ? [entry(t("View contents"), "document", "topic-open", data), entry(t("Create subtopic"), "folderPlus", "new-topic", { parent: id }), entry(t("Rename"), "edit", "topic-rename", data)]
    : [entry(t("Open"), "document", el.matches(".collection-entry") ? "collection-open" : "open", data)];
  menu(el, [first, id && entry(t("Move …"), "move", "item-move", data), "-", entry(t("More actions …"), "more", !id ? "project-menu" : topic ? "topic-menu" : "item-menu", data)], point);
}
function canvasMenu(point) {
  const { map: { center }, camera, stage } = board, focused = document.body.classList.contains("immersive");
  menu(stage, [entry(t("Add …"), "plus", "add-menu", { parent: center ?? "" }), "-", outward(center), camera.returns ? entry(t("Back to previous view"), "back", "fit") : entry(t("Fit area"), "fit", "fit"),
    entry(t("Areas …"), "dashboard", "areas"), entry(focused ? t("Leave focus mode") : t("Focus mode"), focused ? "shrink" : "expand", "board-focus")], point);
}

/** The menu for what lies at a point. Says whether there is one. */
export function contextAt(target, point) {
  if (publicView || !board || !target.closest?.("#stage")) return false;
  if (arranging) { arrangeMenu(point); return true; }
  const folder = target.closest(".lib-folder[data-target]"), surface = target.closest(".zone, .collection, .board-todos, .board-temp"), node = target.closest(".collection-entry") ?? (!surface && target.closest("[data-key]"));
  if (folder ?? node) { const el = folder ?? node, { target: topic, key, id } = el.dataset; nodeMenu(el, Number(topic ?? key ?? id) || null, point); }
  else if (surface) menu(surface, [entry(t("Fit area"), "fit", "zone", { key: surface.closest(".area").dataset.zone }), entry(t("Arrange areas"), "move", "arrange"), entry(t("Whole whiteboard"), "dashboard", "board-all")], point);
  else if (target.closest("button, select, .board-ui")) return false;
  else canvasMenu(point);
  return true;
}
let held = -Infinity;
/** A finger rested. Where the browser reports a long press itself, the menu is already open. */
export function hold(target, point) { if ($("#menu").hidden && contextAt(target, point)) held = performance.now(); }
document.addEventListener("contextmenu", (e) => { if (performance.now() - held < 1500 || contextAt(e.target, { x: e.clientX, y: e.clientY })) e.preventDefault(); });

// ── Dialogs ─────────────────────────────────────────────────

/** Asks for the title of a new topic. It lights up around the present centre; gone into it is later. */
export async function newTopic(parent) {
  const where = item(parent);
  let created;
  const save = async () => { created = await saveAndReload(insertItem({ kind: "topic", title: $("#nt-title").value, parent })); };
  if (!await ask(where ? t("New subtopic") : t("New main topic"), html`<p class="hint">${where ? t("in “{title}”", { title: where.title }) : t("A main topic is a major area of your project, e.g. “Product strategy” or “Research”.")}</p>
    <input id="nt-title" placeholder="${t("Title")}" autocomplete="off" required>`, t("Create"), { save })) return;
  if (!created) return;
  const { id, title } = created;
  if (S.view === "tree") await showInTree(parent, false, { mark: id });
  toast(where ? t("Topic “{title}” created", { title }) : t("Main topic “{title}” created", { title }));
}

/** Changes the title or the description of a topic. A competing edit stays visible alongside the draft. It never becomes a new write basis. */
async function editTopic(topic, field) {
  const { id, title } = topic, name = field === "title";
  const known = topic[field];
  const answer = ask(name ? t("Rename topic") : t("Description"), name ? html`<input id="tr-title" required autocomplete="off">` : html`<p class="hint">${t("What is “{title}” about?", { title })}</p><textarea id="td-body" rows="6"></textarea>`,
    t("Save"), { wide: !name, save: async () => {
      if (input.value === known.replace(/\r\n?/g, "\n")) return;
      try { await api("PATCH", `/api/items/${id}`, { [field]: input.value, previous: { [field]: known } }); }
      catch (error) {
        // Without an answer the comparison stays the one from before.
        if (error.status === 409) await reload().catch(() => {});
        const now = error.status === 409 && item(id);
        if (now) {
          const current = $("#dialog .known") ?? input.insertAdjacentElement("afterend", document.createElement("div"));
          current.className = "known";
          current.innerHTML = html`<p>${t("Current version on the board")}</p><pre>${now[field]}</pre>`;
        }
        throw error;
      }
      await reload();
    } });
  const input = $(name ? "#tr-title" : "#td-body");
  input.value = known;
  await answer;
}

async function deleteTopic({ id, title }, basis) {
  const n = subtree(id).length, warning = () => tn(n, "The topic contains {n} entry, which is deleted with it. You can undo this right afterwards.", "The topic contains {n} entries, which are deleted with it. You can undo this right afterwards.");
  if (n && !await ask(t("Delete “{title}”?", { title }), html`<p>${warning()}</p>`, t("Delete"), { danger: true })) return;
  await remove(id, basis);
}

const topicOf = (el) => item(el.dataset.id);
Object.assign(ACTIONS, {
  "new-topic": guard((el) => newTopic(Number(el.dataset.parent) || null)),
  "topic-menu": (el) => topicMenu(el, Number(el.dataset.id)),
  "topic-rename": guard((el) => editTopic(topicOf(el), "title")), "topic-describe": guard((el) => editTopic(topicOf(el), "body")), "topic-delete": guard((el) => deleteTopic(topicOf(el), el.dataset)),
  "topic-move": (el) => moveItem(Number(el.dataset.id)), "topic-shift": (el) => shiftTopic(el.dataset.id, Number(el.dataset.step)),
  "show-in-tree": async (el) => {
    if (S.open !== null && matchMedia("(max-width: 900px)").matches) await closeEditor();
    return showInTree(Number(el.dataset.id));
  },
  areas: (el) => {
    const rooms = board.map.areas.slice(1), of = (name) => rooms.find(({ key }) => key === name), temp = of("temp"), tasks = board.map.tasks.length;
    menu(el, [entry(t("Mind map"), "tree", "map-home"), rooms.length > 0 && entry(tc("feature", "Workspaces"), "compass", "landscape"), "-", entry(tasks ? t("Tasks · {n}", { n: tasks }) : t("Create first task"), "task", "find-todos"),
      !of("todo") && assistantAvailable && !S.data.project.archived && entry(t("Organize tasks"), "sort", "td-organize"),
      rooms.filter(({ key }) => key !== "todo" && key !== "temp").map(({ key, label, sign, list }) => entry(`${label} · ${list.length}`, sign, "area", { section: key })),
      temp && entry(temp.list.length ? t("Temporary · {n}", { n: temp.list.length }) : t("Temporary"), "clock", "zone", { key: "temp" }), entry(t("Scratchpad"), "note", "scratchpad"), inkEntries(), "-",
      entry(t("Whole whiteboard"), "fit", "board-all"), !publicView && entry(t("Arrange areas"), "dashboard", "arrange")]);
  },
});
