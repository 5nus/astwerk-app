// What is typed and not saved yet. An entry has one draft, whichever sheet it
// is in. It saves itself after a short pause, outlives a reload of the page and
// a lost connection, and nobody but the person drops it: where somebody else
// changed the same field meanwhile, they see both versions and decide.
import { $, S, api, go, html, item, onResume, openDialog, patchEntry, reload, scoped, t, toast } from "../core.js";

const LABELS = { title: () => t("Title"), body: () => t("Text"), url: () => t("Address") }, PAUSE = 600, DEADLINE = 4000, AGAIN = 10_000;
/** The drafts that hold something, by the key they have in the storage of the session. */
const drafts = new Map();
let told = () => {};
/** `run` hears of everything that changes the state of a draft. */
export const onDraft = (run) => { told = run; };

/** An import or a restore can give the number of an entry to another one, so its time of creation counts too. */
export const keyOf = ({ id, created }) => scoped(`astwerk:editor:${S.data?.project.id}:${id}:${created}${S.data?.generation ? ":" + S.data.generation : ""}`);
export const dirty = ({ patch }) => Object.keys(patch).length > 0;
export const fileChanged = ({ file }) => !!file && file.text !== file.base;
const gone = ({ id, key, generation }) => {
  const entry = item(id);
  return !entry || keyOf(entry) !== key || generation !== (S.data?.generation ?? 0);
};
const previous = ({ base, patch }) => Object.fromEntries(Object.keys(patch).map((name) => [name, base[name]]));

/** Remembers a draft, also for the page that is loaded next, until nothing in it is left to save. */
export function keep(draft) {
  const { key, patch, file } = draft, changed = fileChanged(draft);
  if (dirty(draft) || file) drafts.set(key, draft); else drafts.delete(key);
  try {
    if (dirty(draft) || changed) sessionStorage.setItem(key, JSON.stringify({ generation: draft.generation, previous: previous(draft), patch, ...(changed && { file: { file: file.file, text: file.text, conversion: file.conversion } }) }));
    else sessionStorage.removeItem(key);
  } catch { /* without storage it stays in memory, and leaving the page asks */ }
}

// A reload can beat a save response. Match individual fields again as
// the board catches up. An unmatched draft stays available for review.
function reconcile(draft, entry) {
  if (!draft.recovered || draft.saving || gone(draft)) return draft;
  for (const name of Object.keys(LABELS)) {
    if (draft.patch[name] === entry[name]) delete draft.patch[name];
    if (!Object.hasOwn(draft.patch, name)) draft.base[name] = entry[name];
  }
  if (!dirty(draft)) { draft.error = null; draft.recovered = false; }
  keep(draft);
  return draft;
}
export function newerBoard(draft) {
  if (!draft.recovered || gone(draft)) return false;
  const entry = item(draft.id);
  return Object.keys(draft.patch).some(name => entry[name] !== draft.base[name] && entry[name] !== draft.patch[name]);
}

/**
 * The draft of an entry: { key, id, project, base, patch, error, saving, file }. `base` has the stored values that the
 * changes in `patch` started from, `error` says why they are not saved, `file` { file, base, text } is the text of its file.
 */
export function draftOf(entry) {
  const key = keyOf(entry);
  const held = drafts.get(key);
  if (held?.created) return reconcile(held, entry);
  const draft = { key, created: entry.created, generation: S.data.generation ?? 0, id: entry.id, project: S.data.project.id, base: {}, patch: {}, error: null, saving: null, file: null };
  let left = null;
  try { left = JSON.parse(sessionStorage.getItem(key)); } catch { /* unreadable: nothing is left */ }
  for (const name of Object.keys(LABELS)) {
    const valid = [left?.patch?.[name], left?.previous?.[name]].every((value) => typeof value === "string" || (name === "url" && value === null));
    // The last save may have arrived although its answer did not.
    const open = valid && left.patch[name] !== entry[name];
    draft.base[name] = open ? left.previous[name] : entry[name];
    if (open) draft.patch[name] = left.patch[name];
  }
  if (typeof left?.file?.text === "string") draft.file = { ...left.file, base: null, recovered: true };
  if (dirty(draft)) { draft.error = t("Unsaved draft"); draft.recovered = true; }
  if (left) { draft.generation = left.generation ?? 0; keep(draft); }
  return draft;
}

/** Register unsaved work before the editor is opened. Never silently replay an old session. */
export function recover() {
  const prefix = scoped("astwerk:editor:");
  let keys;
  try { keys = Object.keys(sessionStorage).filter((key) => key.startsWith(prefix)); } catch { return; }
  for (const key of keys) {
    const [project, id] = key.slice(prefix.length).split(":").map(Number);
    const reviewDraft = async () => {
      if (project !== S.data?.project.id) await go("tree", null, project);
      const current = item(id);
      if (current && keyOf(current) === key) (await import("../parts.js")).openItem(id);
      else rescue();
    };
    const entry = project === S.data?.project.id && item(id);
    if (entry && keyOf(entry) === key) {
      const draft = draftOf(entry);
      if (dirty(draft) || fileChanged(draft)) toast(t("Unsaved draft"), "error", {
        label: t("Review draft"), run: reviewDraft,
      });
    } else {
      const inactive = project !== S.data?.project.id && [...S.projects, ...S.archive].some((each) => each.id === project);
      let left;
      try { left = JSON.parse(sessionStorage.getItem(key)); } catch { continue; }
      if (!left?.patch) continue;
      drafts.set(key, { key, id, project, base: left.previous, patch: left.patch, file: left.file, generation: left.generation,
        error: t("Unsaved draft"), orphan: !inactive });
      if (inactive) toast(t("Unsaved draft"), "error", { label: t("Review draft"), run: reviewDraft });
    }
  }
  rescue();
}

/** One keystroke or tick. A change taken back is forgotten with the text it started from: a later return to that text would else count as none. */
export function edit(draft, name, value) {
  draft.recovered = false;
  if (draft.invalid) {
    delete draft.invalid[name];
    draft.error = Object.values(draft.invalid).join(" ") || null;
    if (!draft.error) draft.invalid = null;
  }
  if (value === draft.base[name] && !draft.saving && !draft.error) delete draft.patch[name];
  else draft.patch[name] = value;
  keep(draft);
  later(draft);
}
/** Something was typed: after a short pause it is remembered and saved. */
export function later(draft) {
  clearTimeout(draft.timer);
  draft.timer = setTimeout(save, PAUSE, draft);
  draft.deadline ??= setTimeout(save, DEADLINE, draft);
  told();
}

/** Saves a draft; resolves once it is. After a failure it waits for the person, or for the connection that was missing (`again`). */
export function save(draft, again = false) {
  clearTimeout(draft.timer);
  clearTimeout(draft.deadline);
  draft.deadline = null;
  if (drafts.has(draft.key)) keep(draft);
  if (dirty(draft) && (again === true || !draft.error || draft.invalid)) {
    draft.saving ??= send(draft).finally(() => { draft.saving = null; }).then(async ({ shown, known }) => {
      told();
      // The whole board is read again before anything counts as saved, so the next step builds on the revision that is shown.
      if (shown) await reload(undefined, known).catch((error) => toast(t("The board could not be updated. {error}", { error: error.message }), "error"));
      told();
    });
  }
  return draft.saving;
}
async function send(draft) {
  const { id, base } = draft, quiet = draft.unreached;
  let known, shown = false;
  // What is typed meanwhile, even a return to the old text, goes out in the next round.
  while (dirty(draft)) {
    const patch = { ...draft.patch };
    for (const name of Object.keys(draft.invalid ?? {})) delete patch[name];
    const fields = Object.keys(patch);
    if (!fields.length) break;
    try {
      const was = Object.fromEntries(fields.map(name => [name, base[name]]));
      const saved = await patchEntry(id, { ...patch, project: draft.project, created: draft.created, generation: draft.generation, previous: was }), current = item(id);
      draft.unreached = null;
      draft.error = Object.values(draft.invalid ?? {}).join(" ") || null;
      known = saved.known;
      for (const name of fields) {
        base[name] = saved.next[name];
        if (draft.patch[name] === patch[name]) delete draft.patch[name];
        // The board may already show something newer than this answer.
        if (!gone(draft) && current.item_revision <= saved.next.item_revision) current[name] = saved.next[name];
      }
      shown ||= !gone(draft);
      keep(draft);
    } catch (error) {
      const message = error.message || t("Saving failed");
      const field = error.details?.field ?? (fields.length === 1 ? fields[0] : null);
      if (error.status === 400 && fields.includes(field)) {
        // A correction may already have arrived while this value was in flight.
        if (patch[field] === draft.patch[field]) {
          (draft.invalid ??= {})[field] = message;
          draft.error = Object.values(draft.invalid).join(" ");
          toast(message, "error");
        }
        draft.unreached = null;
        keep(draft);
        continue;
      }
      // Ambiguous validation failures and conflicts need review. Never
      // split or silently repeat an update after a revision conflict.
      draft.invalid = null;
      draft.error = message;
      draft.unreached = !error.status || [429, 500, 502, 503, 504].includes(error.status);
      if (error.status === 404) { draft.orphan = true; rescue(); }
      keep(draft);
      if (!quiet || !draft.unreached) toast(message, "error");
      break;
    }
  }
  return { shown, known };
}

/** A failed save, a conflict or a file still being edited must be resolved
 * before the entry or any of its ancestors can be removed. */
export function hasUnsavedEntries(ids) {
  for (const draft of drafts.values()) if (ids.has(draft.id) && !gone(draft) &&
    (dirty(draft) || fileChanged(draft) || draft.saving || draft.file?.saving)) return true;
  return false;
}

/** Saves everything that is typed. */
export const flush = () => Promise.all([...drafts.values()].map((draft) => {
  if (draft.recovered) reconcile(draft, item(draft.id));
  return save(draft);
}));
addEventListener("beforeunload", (e) => {
  flush();
  if ([...drafts.values()].some((draft) => dirty(draft) || fileChanged(draft))) e.preventDefault();
});
// Phones close a page without asking; by then it is remembered.
addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
// Where only the connection was missing nobody has to decide anything.
const reach = () => { if (!$("#dialog").open) for (const draft of drafts.values()) if (draft.unreached) save(draft, true); };
setInterval(reach, AGAIN);
onResume(reach);

/** Shows both versions after a failed save and lets the person decide. Overwriting still checks the values shown here. */
export async function review(draft, done) {
  if (!draft?.error) return;
  const { items, generation } = await api("GET", `/api/projects/${draft.project}`), stored = items.find(({ id }) => id === draft.id), names = Object.keys(draft.patch);
  if (!stored || keyOf(stored) !== draft.key || draft.generation !== (generation ?? 0)) throw new Error(t("This entry is no longer available. Please copy your draft."));
  const conflict = names.some((name) => ![draft.base[name], draft.patch[name]].includes(stored[name]));
  const choice = await openDialog(html`<h2>${t("Review draft")}</h2><p>${draft.error}</p>
    ${names.map((name) => html`<h3>${LABELS[name]()}</h3><p>${t("On the board")}</p><pre>${stored[name]}</pre><p>${t("Your draft")}</p><pre>${draft.patch[name]}</pre>`)}
    <div class="actions"><button class="btn" value="cancel">${t("Cancel")}</button><button class="btn" value="discard">${t("Discard draft")}</button>${newerBoard(draft) && html`<button class="btn primary" value="edit">${t("Edit draft")}</button>`}<button class="btn ${conflict ? "danger" : "primary"}" value="save">${conflict ? t("Overwrite board with draft") : t("Save again")}</button></div>`, true);
  if (choice === "edit") {
    draft.recovered = false;
  } else if (choice === "save") {
    draft.recovered = false;
    draft.invalid = null;
    for (const name of names) draft.base[name] = stored[name];
    await save(draft, true);
  } else if (choice === "discard") {
    Object.assign(draft, { patch: {}, error: null, invalid: null, unreached: null, recovered: false });
    keep(draft);
    await reload();
  } else return;
  done();
}

/** An entry can vanish elsewhere before the last words typed in it were saved: they are shown once, to be copied. */
let rescuing = false;
export function rescue() {
  if (rescuing) return;
  const available = new Set([...S.projects, ...S.archive].map(({ id }) => id));
  const lost = [...drafts.values()].find((draft) => !draft.told && (dirty(draft) || fileChanged(draft))
    && (draft.orphan || !available.has(draft.project) || (draft.project === S.data?.project.id && gone(draft))));
  if (!lost) return;
  rescuing = true;
  setTimeout(async () => {
    const dialog = $("#dialog");
    if (dialog.open) {
      dialog.addEventListener("close", () => { rescuing = false; rescue(); }, { once: true });
      return;
    }
    if (!drafts.has(lost.key) || (!dirty(lost) && !fileChanged(lost))) {
      rescuing = false;
      return rescue();
    }
    lost.told = true;
    const { patch } = lost, text = [patch.title, patch.url, patch.body, fileChanged(lost) && lost.file.text].filter(Boolean).join("\n\n");
    const closed = openDialog(html`<h2>${t("This entry is gone")}</h2>
      <p>${t("It was deleted or merged elsewhere before your last changes were saved. Copy them if you still need them.")}</p>
      <textarea id="rescue-text" rows="10" readonly aria-label="${t("Your draft")}"></textarea>
      <div class="actions"><button class="btn" value="cancel">${t("Keep draft")}</button><button class="btn" value="discard">${t("Discard draft")}</button><button type="button" class="btn primary" data-copy-draft>${t("Copy")}</button></div>`, true);
    const field = $("#rescue-text");
    field.value = text;
    $("[data-copy-draft]").onclick = () => navigator.clipboard.writeText(text).then(() => toast(t("Copied to clipboard")), () => field.select());
    if (await closed === "discard") {
      Object.assign(lost, { patch: {}, file: null });
      keep(lost);
    }
    rescuing = false;
    rescue();
  });
}
