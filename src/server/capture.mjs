// The ways content comes in: pasted text, whole answers, files and literature lists.
import path from "node:path";
import { fromCsl } from "./bibliography.mjs";
import { parseBibtex } from "./bibtex.mjs";
import { storeBytes } from "./blobs.mjs";
import { splitAnswer, splitCapture, suggestParent } from "./classify.mjs";
import { now } from "./database.mjs";
import { describedFields } from "./descriptions.mjs";
import { UserError } from "./errors.mjs";
import { identify, isMarkdown } from "./file-types.mjs";
import { keepNotes } from "./former-kinds.mjs";
import { decodeBase64 } from "./file-input.mjs";
import { PERSON, addItem, item as itemOf, topics } from "./items.mjs";
import { checkJsonValues } from "./json.mjs";
import { MiB, alpha, checkEntries, checkFile } from "./limits.mjs";
import { headingOf, noteFields } from "./notes.mjs";
import { createProject, project as projectOf } from "./projects.mjs";
import { importedText, prefix, text } from "./values.mjs";

export const FILE_LIMIT_BOARD = 200 * MiB;

/** Sharing either creates one complete entry (and possibly the first
 * project), or leaves no screenshot, project or text behind. */
export function saveClip(db, { project, first, title, body, parent, url, image }) {
  const fields = { title: text(title, "Titel", 500), body: text(body, "Text"), parent, url, kind: url ? "source" : "note" };
  if (project !== null && !Number.isSafeInteger(project)) throw new UserError("Ungültige Projekt-ID.");
  if (parent !== null && parent !== "auto" && !Number.isSafeInteger(parent)) throw new UserError("Ungültige übergeordnete ID");
  return db.write(() => {
    const id = project === null ? createProject(db, first).id : projectOf(db, project).id;
    if (image !== undefined) {
      const bad = () => new UserError("Ungültiges Bildschirmfoto.", 415);
      if (typeof image !== "string" || image.length > 14_000_000) throw bad();
      const [, mime] = /^data:(image\/(?:png|jpeg));base64,/.exec(image) ?? [];
      if (!mime) throw bad();
      const bytes = decodeBase64(image, 10_500_000);
      checkFile(bytes.length);
      const name = `screenshot-${now().slice(0, 19).replace(/[:T]/g, "-")}`;
      const type = identify(bytes, { name, mime });
      if (type.mime !== mime) throw bad();
      Object.assign(fields, { kind: "source", file: storeBytes(db, bytes), fileName: type.name, mime });
    }
    return addItem(db, id, fields);
  });
}
const amount = (count) => `${count} ${count === 1 ? "Eintrag" : "Einträge"}`;
const sizeOf = (entries) => entries.reduce((sum, entry) => sum + 1 + sizeOf(entry.children), 0);
/** Creates entries with everything below them; returns all of them. */
function insert(db, project, entries, by, origin) {
  return entries.flatMap(({ parent, children, ...fields }) => {
    const created = addItem(db, project, { ...fields, parent, origin }, by);
    return [created, ...insert(db, project, children.map((child) => ({ ...child, parent: created.id })), by, origin)];
  });
}

/** Turns pasted text into entries; `dry` only returns the plan. */
export function capture(db, id, input, { parent = "auto", origin = "Eingefügt", description, dry = false, actor = PERSON, review = false } = {}) {
  const entries = splitCapture(text(input, "Text"));
  if (!entries.length) throw new UserError("Kein Text zum Übernehmen");
  checkEntries(sizeOf(entries));
  if (description !== undefined) {
    const documents = entries.filter(entry => entry.kind === "document");
    if (documents.length !== 1) throw new UserError("Für eine Zusammenfassung genau ein Dokument übernehmen. Mehrere Dokumente einzeln mit add_items anlegen.");
    documents[0].metadata = describedFields(documents[0], description);
  }
  const { id: project } = projectOf(db, id), under = parent === "auto" || parent === null ? null : itemOf(db, parent);
  if (under && under.project !== project) throw new UserError("Übergeordneter Eintrag gehört zu einem anderen Projekt");
  const candidates = parent === "auto" ? topics(db, project) : [];
  const plan = entries.map((entry) => {
    const target = under?.id ?? suggestParent(entry, candidates)?.id ?? null;
    return { ...entry, parent: target, parentTitle: target && itemOf(db, target).title };
  });
  if (dry) return plan;
  return db.write(() => {
    const created = insert(db, project, plan.map(({ parentTitle, ...entry }) => entry), { actor, log: false, review }, origin);
    db.touch(project, actor, `${amount(created.length)} aus „${origin}“ übernommen`, created[0].id);
    return created;
  });
}

/** A first project from one answer of a chat: its sections are the branches of the map. */
export function projectFromAnswer(db, input, { name = "", origin = "Eingefügt", actor = PERSON } = {}) {
  const answer = splitAnswer(text(input, "Text")), branches = answer.branches.map(({ title, entries }) => ({ kind: "topic", title, children: entries }));
  const all = [...branches, ...answer.intro].map((entry) => ({ ...entry, parent: null })), count = sizeOf(all);
  if (!count) throw new UserError("Kein Text zum Übernehmen");
  checkEntries(count);
  return db.write(() => {
    const { id } = createProject(db, text(name, "Name", 200).trim() || answer.name, { actor });
    insert(db, id, all, { actor, log: false }, origin);
    db.touch(id, actor, `${amount(count)} aus „${origin}“ übernommen`);
    return { ...projectOf(db, id), entries: count };
  });
}

/** Literature as CSL-JSON records, also read from BibTeX. The abstract starts the note; its copy in the literature data is what exports use. */
export function importCsl(db, project, records, { parent = "auto", origin = "Literaturliste (CSL-JSON)", ...by } = {}) {
  checkEntries(records.length);
  return db.write(() => records.map((record) => {
    const { title, url, abstract, bibliography } = fromCsl(record);
    return addItem(db, project, { title, body: abstract, kind: "source", parent, origin, url: url?.length <= 2000 ? url : null, bibliography }, by);
  }));
}

/**
 * The one way a file enters: its bytes decide what it is, then it becomes an
 * entry or, with `replace`, the attachment of an existing one. A replaced file
 * stays in the history.
 */
export function saveFile(db, id, { name, mime, bytes, title = "", description, parent = "auto", origin, replace }, { limit, actor = PERSON, review = false, upload = true }) {
  checkFile(bytes.length);
  if (bytes.length > limit) throw new UserError(`Die Datei ist größer als ${Math.floor(limit / MiB)} MiB.`, 413);
  const type = identify(bytes, { name, mime }), heading = type.mime === "text/markdown" ? headingOf(new TextDecoder().decode(bytes.subarray(0, 64 * 1024))) : null;
  title = text(title, "Titel", 500).trim();
  return db.write(() => {
    const { id: project } = projectOf(db, id), sha = storeBytes(db, bytes);
    if (replace === undefined || replace === null) return addItem(db, project, { title: title || (heading && prefix(heading, 500)) || type.name.replace(/\.\w+$/, ""), kind: type.category === "image" ? "source" : "document",
      parent, description, origin: origin ?? actor, file: sha, fileName: type.name, mime: type.mime }, { actor, review, upload });
    const old = itemOf(db, replace);
    if (old.project !== project) throw new UserError("Der zu ersetzende Eintrag gehört zu einem anderen Projekt.");
    if (!old.file) throw new UserError(`Eintrag #${old.id} hat keinen Dateianhang, der ersetzt werden kann.`);
    const next = { ...old, title: title || old.title, fileName: type.name, mime: type.mime };
    // A replacement may have a completely different subject. A previous
    // caption is no evidence about it. Preserve all notes and other fields.
    const metadata = describedFields(next, review && sha !== old.file ? description ?? "" : description);
    db.run("UPDATE items SET file = ?, file_name = ?, mime = ?, title = ?, metadata = ?, review = ?, updated_at = ? WHERE id = ?", sha, type.name, type.mime, next.title, metadata ? JSON.stringify(metadata) : null, Number(review || old.review), now(), old.id);
    db.touch(project, actor, `Anhang von „${old.title}“ ersetzt: ${old.fileName ?? "–"} (${old.file.slice(0, 12)}) → ${type.name} (${sha.slice(0, 12)})`, old.id, { upload });
    return itemOf(db, old.id);
  });
}

/** An upload at the board. Text becomes an editable document, a literature list its sources, everything else a file. */
export function attach(db, project, { name, mime = "application/octet-stream", bytes, description, parent = "auto" }, { hosted = false, ...by } = {}) {
  checkFile(bytes.length);
  name = path.basename(text(name || "Datei", "Dateiname", 300));
  // Only the app that supplied a file may be named as its author.
  const sourceOf = fallback => by.review ? by.actor : fallback?.length > 200 ? prefix(fallback, 199) + "…" : fallback;
  const content = () => importedText(bytes);
  if (/\.(bib|bibtex)$/i.test(name)) {
    const records = parseBibtex(content());
    if (records.length) return importCsl(db, project, records, { parent, origin: sourceOf("Literaturliste (BibTeX)"), ...by });
  }
  if (/\.json$/i.test(name)) {
    if (hosted) checkJsonValues(bytes);
    const source = content();
    let records;
    try { records = JSON.parse(source); } catch { throw new UserError("JSON-Datei ist nicht lesbar"); }
    if (Array.isArray(records) && records.every((record) => typeof record?.title === "string" && typeof record.type === "string")) return importCsl(db, project, records, { parent, origin: sourceOf(undefined), ...by });
    throw new UserError("Unbekanntes JSON. Projekt-Exporte bitte in den Einstellungen importieren; Literatur als CSL-JSON (z. B. aus Zotero).");
  }
  if (isMarkdown(name, mime)) {
    if (alpha() && identify(bytes, { name, mime }).category !== "text") throw new UserError("Für einen Texteintrag wird eine UTF-8-Textdatei benötigt.", 415);
    const { notes, ...fields } = noteFields(content(), name);
    return db.write(() => {
      const entry = addItem(db, project, { ...fields, parent, description, origin: sourceOf(name) }, { ...by, upload: true });
      keepNotes(db, entry.project, notes, () => entry.id);
      return [entry];
    });
  }
  return [saveFile(db, project, { name, mime, bytes, parent, description, origin: sourceOf(name) }, { limit: FILE_LIMIT_BOARD, ...by })];
}
