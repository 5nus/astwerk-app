// The start of the interface and the frame around every view: sidebar, header,
// the open view, and the sheets beside it. It draws them when the state
// changes and looks after what connected AI apps change meanwhile.
import { $, $$, ACTIONS, POLL_MS, S, SCOPED, account, allProjects, api, arrive, ask, assistantAvailable, closeMenu, connectionsAvailable, desktop, downloadFile, downloadUrl, fill, go, guard, html, inDashboardTopic, isTopic, item, moves, onRender, onResume, publicView, raw, reload, remember, render, route,
  scoped, stored, sync, t, tn, toast, togglePin, waiting } from "./core.js";
import { archiveProject, everything, here, missing, openItem, part, showInTree, unarchiveProject } from "./parts.js";
import { placeOnBoard, renderTop, showPlace } from "./shell/header.js";
import { drawField } from "./shell/field.js";
import { takeClip } from "./shell/handed.js";
import { busy, listen } from "./shell/input.js";
import { openInstall } from "./shell/install.js";
import { loadSidebar, mountSidebar, renderSide } from "./shell/sidebar.js";
import "./shell/hint.js";

const view = $("#view");
const PAGES = { settings: () => t("Settings"), integrations: () => t("Your AI"), trash: () => t("Trash"), archive: () => t("Archive") };
/** The part that shows a view. */
const partOf = (view = S.view, project = S.data) => (PAGES[view] ? "settings" : !project ? null : view === "tree" ? "board" : view);

// ── Drawing ─────────────────────────────────────────────────

/** The first steps show until somebody has put them away. */
const beginning = () => !publicView && stored.read(scoped("astwerk:start"))?.status !== "done";

function title() {
  if (PAGES[S.view]) return `${PAGES[S.view]()} · Astwerk`;
  if (!S.data) return "Astwerk";
  const within = { topic: () => item(S.topic).title, control: () => t("Control Center"), contents: () => t("Contents"), compose: () => t("Create a document"), learn: () => t("Learn") }[S.view]?.();
  return `${within ? `${within} · ` : ""}${S.data.project.name} · Astwerk`;
}
const welcome = () => html`<div class="welcome"><img src="/astwerk.svg" alt="">
  <h1>${S.archive.length ? t("No active project") : t("Welcome to Astwerk")}</h1>
  <p>${S.archive.length ? t("Completed projects are in the archive.") : t("Start with a blank project or paste a reply from your chat.")}</p>
  <button type="button" class="link" data-act="new-project">${t("Create a project yourself")}</button></div>`;

/** Lists keep their place while the same view is drawn again. */
function keepScroll(run) {
  // The board moves through its camera and has no place to keep.
  const page = S.view === "tree" ? null : view.firstElementChild, top = page?.scrollTop, tops = new Map($$("[data-scroll-key]").map((el) => [el.dataset.scrollKey, el.scrollTop]));
  run();
  for (const el of $$("[data-scroll-key]")) if (tops.has(el.dataset.scrollKey)) el.scrollTop = tops.get(el.dataset.scrollKey);
  if (top && view.firstElementChild) view.firstElementChild.scrollTop = top;
}

let shown = null;
onRender((change) => {
  const loading = missing([partOf(), inDashboardTopic() && "dashboard", S.open !== null && "editor", beginning() && "start"].filter(Boolean));
  // Everything is drawn as soon as its part is here, by then perhaps for another place.
  if (loading.length) return Promise.all(loading.map(part)).then(() => render(), (error) => toast(error.message, "error"));
  here.editor?.flush();
  closeMenu();
  if (inDashboardTopic()) here.dashboard.rememberPosition(view);
  followAssistant(S.data?.project.id ?? null);
  const body = document.body, key = `${S.view}:${S.data?.project.id}:${S.topic}`, same = key === shown, turned = !shown?.startsWith(`${S.view}:`);
  body.classList.remove("side-open");
  // On the same board only the map and the line above it change.
  if (change === "board" && same && S.view === "tree" && S.open === null) { here.board.render(view); here.search?.refresh(); return; }
  shown = key;
  if (!publicView) document.title = title();
  body.dataset.view = PAGES[S.view] ? "page" : S.data ? S.view : "welcome";
  const reading = S.open ?? (S.view === "topic" ? S.topic : null);
  if (!publicView && S.data && reading !== null) remember(reading);
  if (!publicView) renderSide();
  renderTop();
  here.ink?.showInkHeader();
  drawField();
  if (S.view !== "tree" || !S.data) here.board?.leave();
  here.editor?.render();
  here.beside?.render();
  // The sheet of the first steps takes its place before the map measures its own.
  here.start?.render();
  const name = partOf(), run = () => (name ? here[name].render(view) : fill(view, welcome()));
  if (same && change === "editor" && name === "dashboard") here.dashboard.highlight(view);
  else if (same) keepScroll(run);
  else {
    // Settings and "Your AI" are drawn into one element, so the next page would open as far down as the last one was read (B163).
    if (turned && PAGES[S.view] && view.firstElementChild) view.firstElementChild.scrollTop = 0;
    run();
    // A page is laid down over the one before. The map has its own ways to arrive.
    if (name !== "board") arrive(view.firstElementChild);
  }
  here.search?.refresh();
});

// ── The assistant and other writers ─────────────────────────

// The assistant looks for margin notes when a project is opened. Filing
// has its own explicit permission and runs independently of the open view.
let followed = null, generation, followedRevision, opening = 0;
async function followAssistant(project) {
  if (!assistantAvailable) return;
  const revision = S.data?.project.rev;
  if (followed === project && generation === S.data?.generation) {
    if (revision !== followedRevision) here.ink?.refreshInk(busy);
    followedRevision = revision;
    return;
  }
  followed = project;
  generation = S.data?.generation;
  followedRevision = revision;
  const ticket = ++opening, still = () => ticket === opening && S.data?.project.id === project && S.data.generation === generation;
  if (project === null) return here.ink?.setInk(null);
  const url = `/api/assistant/${project}`;
  try {
    const ink = here.ink ?? await part("ink");
    if (!still()) return;
    ink.setInk(project);
    const saved = ink.beginInkUpdate();
    let state = await api("GET", url);
    if (!still()) return;
    saved(state);
    if (!state.enabled || !state.pending) return;
    const analyzed = ink.beginInkUpdate();
    // Another window may have asked first.
    if (!state.running) state = await api("POST", `${url}/analyze`, {}).catch((error) => { if (error.status === 429 && still()) return api("GET", url); throw error; });
    while (still() && state.running) {
      await new Promise((done) => setTimeout(done, 1800));
      if (!still()) return;
      state = await api("GET", url);
    }
    // A held pen, menu or dialog can finish first. The ordinary poll
    // picks up the new list without starting another analysis.
    if (still() && !busy()) analyzed(state);
  } catch { /* the settings of the assistant show its last error */ }
}

// Changes from connected apps show up by themselves; never while somebody is in the middle of something.
let polling, listing;
const stopPoll = () => { polling?.abort(); listing?.abort(); };
async function poll() {
  const { id } = S.data?.project ?? {}, open = () => S.data?.project.id === id && S.trashing !== id;
  if (!id || polling || S.restoring || !open() || document.hidden || busy()) return;
  polling = new AbortController();
  const { signal } = polling;
  try {
    const { rev, temporaryRevision, workspaceRevision, filing, inkRevision } = await api("GET", `/api/projects/${id}/rev`, undefined, signal);
    if (signal.aborted || busy() || !open()) return;
    if (assistantAvailable && inkRevision !== undefined) here.ink?.refreshInk(busy, inkRevision);
    if (rev !== S.data.project.rev || temporaryRevision !== S.temporary?.revision) await reload(busy);
    if (filing && assistantAvailable && open() && !busy()) {
      const key = scoped(`astwerk:filing:${id}`);
      if (stored.get(key) !== filing.at && !$("#toast.show")) {
        stored.set(key, filing.at);
        const message = filing.failed ? t("Automatic filing paused.")
          : filing.created ? tn(filing.created, "The assistant added and filed {n} task.", "The assistant added and filed {n} tasks.")
          : filing.filed ? tn(filing.filed, "The assistant filed {n} task.", "The assistant filed {n} tasks.")
          : t("The assistant finished checking the tasks.");
        toast(message, "", { label: t("Review"), run: guard(async () => {
          await part("todos");
          if (open()) await ACTIONS["td-organize"]({ dataset: { mode: "automatic" } });
        }) });
      }
    }
    await loadSidebar(workspaceRevision);
  } catch (error) {
    // An app moved the open project to the trash: show what is left. Anything else is asked again.
    if (open() && /Projekt nicht gefunden/.test(error.raw)) await sync().catch(() => {});
  } finally { polling = null; }
}
const inList = (projects) => JSON.stringify(projects.map(({ id, name, archived }) => [id, name, !!archived]).sort(([a], [b]) => a - b));
/** The open project knows nothing of the others, and on a page none is open: what an app creates, renames or puts away. */
async function pollProjects() {
  // The first steps open the first project themselves.
  if (listing || S.restoring || S.trashing || document.hidden || busy() || (!S.data && $("#start:not([hidden])"))) return;
  listing = new AbortController();
  const { signal } = listing;
  try {
    const projects = await api("GET", "/api/projects", undefined, signal);
    if (signal.aborted || busy() || S.restoring || S.trashing || inList(projects) === inList(allProjects())) return;
    if (!S.data && S.view === "tree") return await sync();
    await loadSidebar(null);
    if (["integrations", "archive", "trash"].includes(S.view)) render();
  } catch { /* the next look asks again */ } finally { listing = null; }
}

// ── Going places ────────────────────────────────────────────

/** Goes somewhere that may have to be fetched; says so if that takes, and offers to try again if it fails. */
async function travel(label, run, failed = "") {
  const done = waiting(label);
  try { await run(); }
  catch (error) { toast(failed + error.message, "error", { label: t("Try again"), run: () => travel(label, run, failed) }); }
  finally { done(); }
}
const openView = (el) => {
  const next = el.dataset.view ?? el.dataset.page, focused = document.activeElement === el;
  return travel(t("Loading…"), async () => {
    await go(next, next === "tree" ? S.lastFocus : null);
    if (focused && document.activeElement === document.body) $(".switch .on")?.focus({ preventScroll: true });
  });
};
const SIDE = scoped("astwerk:sidebar"), narrow = matchMedia("(max-width: 900px)");
function toggleSide() {
  const { classList } = document.body;
  if (narrow.matches) classList.toggle("side-open");
  else stored.write(SIDE, classList.toggle("side-closed") ? "closed" : "open");
}

const exported = suffix => guard(async () => {
  const { id } = S.data.project, url = `/api/projects/${id}/export`;
  if (account || publicView) return downloadFile(downloadUrl(url + suffix));
  const { lost, historyDamage, confirmation, version } = await api("GET", url + "/check" + (!suffix ? "?json=1" : ""));
  if (S.data?.project.id !== id) return;
  if (lost.length) {
    if (await ask(t("Some attachments are missing or damaged"), html`
      <p>${t("Download the readable text and intact files as a partial Markdown ZIP? It lists the missing files and cannot be restored as an exact copy.")}</p>
      ${historyDamage && html`<p>${t("The project history is damaged")}</p>`}
      <ul class="backup-projects">${lost.map(name => html`<li>${name}</li>`)}</ul>`, t("Download partial ZIP")))
      downloadFile(`${url}/rescue?confirmation=${confirmation}`);
    return;
  }
  if (historyDamage && !await ask(t("The project history is damaged"),
    html`<p>${t("This export saves the current entries without the history. You can import them as a new project. Keep the original folder for recovery.")}</p>`,
    t("Export current entries"))) return;
  downloadFile(`${url}${suffix}?version=${version}`);
});
Object.assign(ACTIONS, {
  project: (el) => {
    here.search?.reset();
    return travel(t("Loading project…"), () => go("tree", null, Number(el.dataset.id)), `${t("The project could not be loaded")}. `);
  },
  view: openView, page: openView,
  "topic-back": () => inDashboardTopic() ? here.dashboard.backToDashboard() : go("tree", S.lastFocus),
  "open-side": () => document.body.classList.add("side-open"), "close-side": () => document.body.classList.remove("side-open"),
  "toggle-side": toggleSide, "fold-side": toggleSide,
  /** Opens an entry at the side, a topic with all its contents. */
  open: (el) => { const entry = item(el.dataset.id); return isTopic(entry) ? go("topic", entry.id) : entry && openItem(entry.id); },
  pin: (el) => {
    const entry = item(el.dataset.id);
    if (!entry) return;
    const { title } = entry, on = togglePin(entry.id);
    render();
    toast(on ? t("Pinned “{title}”", { title }) : t("“{title}” unpinned", { title }));
  },
  // One step out of where the board is, as zooming out would: a topic leads to the map of the project, the map or a room to the whole board.
  home: () => {
    if (inDashboardTopic()) return ACTIONS["topic-back"]();
    const { center, room, whole } = placeOnBoard();
    return S.view !== "tree" ? go("tree") : center !== null && !room && !whole ? showInTree(null, true) : ACTIONS["board-all"]();
  },
  place: ({ dataset: { id } }) => (S.view === "topic" || SCOPED.includes(S.view) ? go(S.view, Number(id)) : showInTree(Number(id), true)),
  "archive-project": guard(() => archiveProject(S.data.project)), "unarchive-project": guard(() => unarchiveProject(S.data.project)),
  "export-project": exported(""), "export-markdown": exported("/markdown"),
});

// ── Starting ────────────────────────────────────────────────

/** The frame in the interface language; `data-text` and `data-label` name the texts in index.html. */
function frame() {
  for (const el of $$("[data-text]")) el.textContent = t(el.dataset.text);
  for (const el of $$("[data-label]")) el.setAttribute("aria-label", t(el.dataset.label));
  $("#drop-hint").textContent = t("Drop file here");
  drawField();
}
document.addEventListener("astwerk:language", () => {
  closeMenu();
  if ($("#dialog").open) $("#dialog").close("cancel");
  $("#toast").className = "";
  $("#toast").replaceChildren();
  frame();
  here.editor?.render(true);
  shown = null;
  render();
});
// Keep the project under a modal fixed until its result has been handled.
const followLocation = guard(() => {
  const dialog = $("#dialog");
  if (dialog.open) dialog.addEventListener("close", followLocation, { once: true });
  else return sync();
});
addEventListener("popstate", followLocation);

/** The map measures its words before it lays them down, so the typefaces come first; a slow one is not waited for. */
const lettering = Promise.race([
  Promise.allSettled([['500 16px "Hanken Grotesk"'], ['600 16px "Hanken Grotesk"'], ['600 17px "Klee One"', "AŁ"]].map((face) => document.fonts.load(...face))),
  new Promise((done) => setTimeout(done, 1200)),
]);
/** While the first project is fetched the pen draws the core of the map. */
const CORE = raw('<svg viewBox="0 0 76 76" aria-hidden="true"><path pathLength="1" d="M40 7C59 8 70 22 69 39 68 57 55 69 37 69 19 68 7 56 7 38 8 20 21 7 41 7"/><path pathLength="1" d="M36 10C55 8 68 21 66 40 65 58 51 67 35 66 18 64 9 52 11 36 13 20 25 10 38 10"/></svg>');

async function start() {
  fill(view, html`<div class="welcome waiting" role="status">${CORE}${t("Loading projects…")}</div>`);
  try {
    if (publicView) (await import("./site/visit.js")).mount();
    // Load the requested view alongside its data. A failed speculative import is
    // handled by render only if that view is still the destination.
    const { page, view: place, project } = route(), first = partOf(page ?? place, project);
    if (first && !publicView) for (const name of missing([first])) part(name).catch(() => {});
    // Keep the search field hidden until it can accept its very first keystroke.
    await sync(Promise.all([lettering, part("search"), !publicView && loadSidebar().catch((error) => toast(error.message, "error"))]));
    if (!publicView) (await import("./entry/drafts.js")).recover();
    const clip = !publicView && takeClip();
    if (clip) guard((await part("clip")).saveClip)(clip);
    // A website can link straight to the installation: /?installieren
    else if (!desktop && new URLSearchParams(location.search).has("installieren")) {
      history.replaceState(null, "", `/${location.hash}`);
      guard(openInstall)();
    }
  } catch (error) {
    fill(view, html`<div class="welcome"><h1>${t("The project could not be loaded")}</h1><p role="alert">${error.message}</p><button class="btn primary" type="button">${t("Try again")}</button></div>`);
    $("button", view).onclick = start;
  }
  (globalThis.requestIdleCallback ?? setTimeout)(() => everything());
}

document.body.classList.toggle("side-closed", stored.read(SIDE) === "closed");
frame();
listen(toggleSide);
if (!publicView) {
  mountSidebar();
  // A visible board keeps receiving changes from other devices, even while somebody only reads.
  setInterval(poll, POLL_MS);
  setInterval(pollProjects, 3 * POLL_MS);
  addEventListener("beforeunload", stopPoll);
  addEventListener("pagehide", stopPoll);
  onResume(() => { poll(); pollProjects(); });
  if (assistantAvailable) setTimeout(guard(async () => (await import("./settings/assistant.js")).watchAssistantRequests()), 3000);
  if (connectionsAvailable) setTimeout(guard(async () => (await import("./settings/connect.js")).watchPlace()), 2000);
  // By now a new version has been looked for (server/updates.mjs), and nobody is kept waiting by the question.
  if (!account) setTimeout(guard(async () => (await import("./settings/updates.js")).watchUpdates()), 60_000);
}
start();
