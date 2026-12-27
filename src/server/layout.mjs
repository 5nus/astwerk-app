// The project bar: projects (`p-12`) and folders of them (`f-…`) in the order
// the person gave them. An AI application sees and moves only its share.
import { UserError, conflict } from "./errors.mjs";
import { projects, trashedProjects } from "./projects.mjs";
import { isObject } from "./values.mjs";

export const projectKey = (id) => `p-${id}`;
const COLOR = /^(violet|blue|teal|green|amber|rose|hue-\d{1,3}\.\d{2})$/;
const existing = (db) => new Set([...projects(db), ...trashedProjects(db)].map(({ id }) => projectKey(id)));
const stale = (revision) => conflict("Projektleiste wurde geändert. Aktuelle Revision laden.", revision, { workspace: true });

export function readLayout(db) {
  const saved = db.get("SELECT rev, layout FROM workspace_layout WHERE id = 1"), { root, folders } = saved ? JSON.parse(saved.layout) : { root: [], folders: [] }, known = existing(db);
  return { revision: saved?.rev ?? 0, root: root.filter((key) => !key.startsWith("p-") || known.has(key)), folders: folders.map((folder) => ({ ...folder, children: folder.children.filter((key) => known.has(key)) })) };
}

export function saveLayout(db, next) {
  return db.write(() => {
    const { revision: current } = readLayout(db);
    if (next?.expected_revision !== current) throw stale(current);
    if (!Array.isArray(next.root) || !Array.isArray(next.folders) || next.folders.length > 1000 || next.root.length > 10_000) throw new UserError("Ungültige Projektleiste");
    // Every key is used once.
    const free = existing(db), folderKeys = new Set();
    const place = (key) => { if (!free.delete(key)) throw new UserError("Unbekanntes oder mehrfach einsortiertes Projekt"); return key; };
    const folders = next.folders.map((folder) => {
      if (!isObject(folder)) throw new UserError("Ungültiger Projektordner");
      const { key, name, color, open, children } = folder;
      if (typeof key !== "string" || !/^f-[a-zA-Z0-9-]{1,60}$/.test(key) || folderKeys.has(key) ||
          typeof name !== "string" || !name.trim() || name.length > 200 || !name.isWellFormed() || name.includes("\0") ||
          typeof color !== "string" || !COLOR.test(color) || (open !== undefined && typeof open !== "boolean") ||
          !Array.isArray(children) || children.length > 10_000)
        throw new UserError("Ungültiger Projektordner");
      folderKeys.add(key);
      return { key, name: name.trim(), color, open: open === true, children: children.map(place) };
    });
    const root = next.root.map((key) => (folderKeys.delete(key) ? key : place(key)));
    if (folderKeys.size) throw new UserError("Projektordner fehlt auf der obersten Ebene");
    db.run("INSERT INTO workspace_layout(id, rev, layout) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, layout = excluded.layout", current + 1, JSON.stringify({ root, folders }));
    return { revision: current + 1, root, folders };
  });
}

/** The bar as somebody sees it who may see only the `allowed` projects. */
export function projectLayout(db, allowed, { includeEmpty = false } = {}) {
  const layout = readLayout(db), keys = new Set(allowed.map(({ id }) => projectKey(id)));
  const folders = layout.folders.map((folder) => ({ ...folder, children: folder.children.filter((key) => keys.has(key)), empty: !folder.children.length }))
    .filter(({ children, empty }) => children.length || (includeEmpty && empty)).map(({ empty, ...folder }) => folder);
  const inFolders = new Set(folders.flatMap(({ children }) => children)), folderKeys = new Set(folders.map(({ key }) => key));
  const root = layout.root.filter((key) => keys.has(key) || folderKeys.has(key));
  return { revision: layout.revision, root: [...new Set([...root, ...[...keys].filter((key) => !inFolders.has(key))])], folders };
}

/** Puts `proposed` into the places of the editable keys of `prior`; the others keep theirs. */
function weave(prior, editable, proposed) {
  const rest = [...proposed];
  return [...prior.flatMap((key) => (editable(key) ? rest.splice(0, 1) : [key])), ...rest];
}
/** Saves that share. Folders with projects the caller may not write keep their name, colour and order of those. */
export function saveProjectLayout(db, draft, allowed, { includeEmpty = false } = {}) {
  return db.write(() => {
    const saved = readLayout(db);
    if (draft.expected_revision !== saved.revision) throw stale(saved.revision);
    const visible = projectLayout(db, allowed, { includeEmpty });
    const own = new Set(allowed.map(({ id }) => projectKey(id))), locked = new Set(allowed.filter(({ aiAccess }) => aiAccess !== "write").map(({ id }) => projectKey(id)));
    const shown = new Set(visible.folders.map(({ key }) => key)), stored = new Set(saved.folders.map(({ key }) => key)), desired = new Map(draft.folders.map((folder) => [folder.key, folder]));
    const top = new Set(draft.root), denied = () => { throw new UserError("Die Änderung betrifft einen nicht freigegebenen Ordner oder ein geschütztes Projekt.", 403); };
    if (!includeEmpty && !allowed.some(project => project.aiAccess === "write")) denied();
    if (desired.size !== draft.folders.length || top.size !== draft.root.length) throw new UserError("Die Projektleiste enthält doppelte Schlüssel.");
    if (draft.root.some((key) => !desired.has(key) && !own.has(key))) denied();
    for (const { key, children } of draft.folders) {
      if (!top.has(key)) throw new UserError("Projektordner fehlt auf der obersten Ebene");
      if (!includeEmpty && !children.length && !stored.has(key)) denied();
      if ((stored.has(key) && !shown.has(key)) || !children.every((child) => own.has(child))) denied();
    }
    const fixedRoots = new Set(locked);
    for (const folder of saved.folders) {
      const next = desired.get(folder.key);
      if (!shown.has(folder.key)) desired.set(folder.key, folder);
      else if (folder.children.some((key) => !own.has(key) || locked.has(key))) {
        fixedRoots.add(folder.key);
        if (next?.name !== folder.name || next.color !== folder.color || next.open !== folder.open) denied();
        desired.set(folder.key, { ...next, open: folder.open, children: weave(folder.children, (key) => own.has(key), next.children) });
      }
    }
    // A folder may contain unseen or read-only projects. Keep its position
    // among surviving keys, even when some editable keys leave the root.
    const existing = new Set(visible.root), before = visible.root.filter(key => top.has(key)), reordered = draft.root.filter(key => existing.has(key));
    for (const [i, key] of before.entries()) if (fixedRoots.has(key) && reordered[i] !== key) denied();
    if (visible.root.some(key => fixedRoots.has(key) && !top.has(key))) denied();
    saveLayout(db, { expected_revision: draft.expected_revision, root: weave(saved.root, (key) => own.has(key) || shown.has(key), draft.root), folders: [...desired.values()] });
    const after = projectLayout(db, allowed, { includeEmpty }), fixed = (keys = []) => keys.filter((key) => locked.has(key)).join();
    if (fixed(visible.root) !== fixed(after.root) || visible.folders.some(({ key, children }) => fixed(children) && fixed(children) !== fixed(after.folders.find((folder) => folder.key === key)?.children))) denied();
    return after;
  });
}
