// A folder of Markdown notes as a new project, whether this app exported it,
// Obsidian or something else wrote it. Folders become topics, a note of the
// same name inside supplies their text; notes become entries; other files
// entries with an attachment; links in the texts relations. Files are
// { path, size, read() }. The result is a document for importProject and a
// report that names everything that was not taken over as it was.
import { hash } from "node:crypto";
import path from "node:path";
import { UserError } from "./errors.mjs";
import { identify } from "./file-types.mjs";
import { KNOWN_KINDS, KNOWN_RELATIONS, hadStatus } from "./former-kinds.mjs";
import { checkJsonValues } from "./json.mjs";
import { MiB, alpha } from "./limits.mjs";
import { foreignBlocks, noteBody, noteDetails, parseNote, splitProperties, validUrl, withProperties } from "./notes.mjs";
import { importTodos } from "./todos.mjs";
import { importedText, isObject, prefix } from "./values.mjs";
import { ATTACHMENTS, META, bodyHash, isCopy, namer, wikilinks } from "./vault.mjs";
import { mapLines, quotedFences, replaceCode } from "../shared/markdown-fences.mjs";
import { STATUS } from "../shared/vocabulary.mjs";

const TITLE = 500, TEXT = 1_000_000, ALL_NOTES = 400 * MiB, ORIGIN = "Markdown-Import";
const { basename, dirname, extname, join } = path.posix, { compare } = new Intl.Collator();
const folderOf = (file) => (file.includes("/") ? dirname(file) : ""), depth = (file) => file.split("/").length;
/** A whole number stated as a property; ones of more than 15 digits are not ours. */
const whole = (value) => (/^\d{1,15}$/.test(value) ? Number(value) : null);
const fromTheTop = (a, b) => depth(a) - depth(b) || compare(a, b);
export const isHidden = (file) => file.split("/").some((part) => part.startsWith(".") || part === "__MACOSX");

/** Lets other requests through every now and then. */
function breather() {
  let since = performance.now();
  return async () => { if (performance.now() - since > 30) { await new Promise(setImmediate); since = performance.now(); } };
}

/** What a text links to: wikilinks, embeds and relative Markdown links outside of code. */
function references(text) {
  const fenced = quotedFences();
  const prose = mapLines(text, line => fenced(line) ? "" : replaceCode(line, () => " "));
  const found = wikilinks(prose);
  for (const [, inside] of prose.matchAll(/\]\(((?:[^()\n]|\([^()\n]*\))*)\)/g)) {
    const target = (/^\s*<([^<>]*)>/.exec(inside)?.[1] ?? inside.split(/\s"/)[0]).trim().split("#")[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    try { found.push(decodeURIComponent(target)); } catch { found.push(target); }
  }
  return found;
}
/** Finds the file a link means, as Obsidian does: by its path from the top or from the note, by its name closest to the top, by an alias. */
function resolver(files, notes, ambiguous) {
  const exact = new Map([...files.map((file) => [file.toLowerCase(), file]), ...files.map((file) => [file, file])]), named = new Map(), aliases = new Map();
  for (const file of files.toSorted(fromTheTop)) {
    const name = basename(file).toLowerCase();
    for (const key of new Set([name, name.replace(/\.(md|markdown)$/, "")])) named.set(key, [...named.get(key)?.slice(0, 1) ?? [], file]);
  }
  for (const { file, properties } of notes) for (const alias of [properties.aliases, properties.alias].flat()) {
    const key = typeof alias === "string" && alias.normalize("NFC").toLowerCase();
    if (key && !aliases.has(key)) aliases.set(key, file);
  }
  return (link, from) => {
    const target = link.replaceAll("\\", "/").replace(/^\/+/, "").normalize("NFC"), near = join(dirname(from), target);
    for (const place of [target, `${target}.md`, near, `${near}.md`]) { const file = exact.get(place) ?? exact.get(place.toLowerCase()); if (file) return file; }
    const [first, second] = named.get(basename(target).toLowerCase()) ?? [];
    if (second) ambiguous.add(`${link} → ${first}`);
    return first ?? aliases.get(target.toLowerCase());
  };
}

export async function readVault(files, { name = ORIGIN, largest = Infinity, longest } = {}) {
  const report = { damaged: [], notes: 0, topics: 0, attachments: 0, links: 0, hidden: 0, skipped: [], warnings: [], properties: new Set(), unresolved: new Set(), ambiguous: new Set() };
  const warn = (file, what) => report.warnings.push(`${file}: ${what}`), rest = breather();
  const all = new Map(), unique = namer((each) => each);
  for (const file of files) {
    const wanted = file.path.replaceAll("\\", "/").replace(/^\/+/, "").normalize("NFC"), extension = extname(wanted);
    if (isHidden(wanted)) report.hidden++;
    if (isHidden(wanted) || isCopy(wanted)) continue;
    // Two names that differ only in how they write an accent are one name here; both files are kept.
    const given = unique("", wanted.slice(0, wanted.length - extension.length), extension) + extension;
    if (given !== wanted) warn(wanted, `Name kommt doppelt vor, als ${given} übernommen`);
    all.set(given, file);
  }

  const own = all.has(`${META}/Projekt.md`), inside = [...all.keys()].filter((file) => !file.startsWith(`${META}/`)).sort(compare);
  const losses = all.get(`${META}/FEHLENDE-DATEIEN.txt`);
  if (losses) {
    const lines = losses.size <= 2 * MiB && importedText(losses.read()).trim();
    if (lines) {
      for (const line of lines.split(/\r?\n/, 65_536)) if (line.trim()) report.damaged.push(prefix(line, 500));
    }
    if (!report.damaged.length) report.damaged.push(`${META}/FEHLENDE-DATEIEN.txt`);
  }
  const notes = new Map(), others = [];
  let size = 0;
  for (const file of inside) {
    await rest();
    const source = all.get(file), keep = (why) => { others.push(file); warn(file, `${why}, als Datei übernommen`); };
    if (!/\.(md|markdown)$/i.test(file) || (own && file.startsWith(`${ATTACHMENTS}/`))) { others.push(file); continue; }
    if (source.size > 4 * TEXT) { keep("zu lang für einen Eintrag"); continue; }
    if ((size += source.size) > ALL_NOTES) throw new UserError("Die Notizen sind zusammen zu groß für einen Import.", 413);
    const text = importedText(source.read()), note = text.length <= TEXT || own ? parseNote(text) : null;
    // Our headers and appendix are outside the entry’s text budget.
    if (text.length > TEXT && (!own || !/^[a-f0-9]{16}$/.test(note.properties.astwerk_body) || noteBody(note).length > TEXT)) keep("zu lang für einen Eintrag");
    else notes.set(file, { file, ...note });
  }

  // What a note names as its attachment is no entry of its own, and the folder it lies in no topic.
  const resolve = resolver(inside, notes.values(), report.ambiguous), owners = new Map();
  for (const note of notes.values()) {
    const { astwerk_file: reference, astwerk_file_sha256: expected } = note.properties;
    if (reference === undefined && expected === undefined) continue;
    const [link, extra] = wikilinks(typeof reference === "string" ? reference : "");
    const file = link && !extra && resolve(link, note.file), target = link?.normalize("NFC");
    // A similarly named file elsewhere is not a substitute for the one
    // declared by an export, even when its text is identical.
    if (!file || notes.has(file) || (file !== target && file !== target + ".md")) {
      report.damaged.push(prefix(link || note.file, 500));
      continue;
    }
    if (!owners.has(file)) owners.set(file, []);
    owners.get(file).push(note);
  }
  // Older exports kept the attachment hashes only in the optional project
  // copy. Never replace the edited Markdown with that copy just to verify it.
  const legacy = new Map();
  if (own && copiesIn(files).length === 1 && owners.values().some(group => group.some(note => note.properties.astwerk_file_sha256 === undefined))) {
    try {
      const { data } = readCopy(files, { largest, longest });
      for (const { id, file } of data.items) if (file) legacy.set(id, file);
    } catch (error) {
      if (!(error instanceof UserError) || ![400, 413, 415].includes(error.status)) throw error;
      report.warnings.push("Die Astwerk-Kopie ist beschädigt.");
    }
  }
  const folders = new Map();
  for (const file of inside) if (!owners.has(file)) for (let folder = folderOf(file); folder && !folders.has(folder); folder = folderOf(folder)) folders.set(folder, null);
  for (const note of notes.values()) {
    const folder = folderOf(note.file);
    if (folder && basename(note.file, extname(note.file)) === basename(folder) && !folders.get(folder)) folders.set(folder, note);
  }

  // Numbers in an export stay, as its texts refer to them. Invented ones are out of reach for any text.
  const stated = new Set(notes.values().map(({ properties }) => whole(properties.astwerk_id)).filter(Boolean)), free = new Set(stated);
  let invented = Number.MAX_SAFE_INTEGER;
  const numbered = (id) => { if (free.delete(id)) return id; while (stated.has(invented)) invented--; return invented--; };
  const items = [], entries = new Map(), topics = new Map(), sources = new Map();
  const add = (file, folder, title, fields) => {
    if (title.length > TITLE) {
      warn(file, `Titel auf ${TITLE} Zeichen gekürzt`);
      if (!fields.body?.includes(title)) fields.body = [title, fields.body].filter(Boolean).join("\n\n");
    }
    if (fields.body?.length > TEXT) throw new UserError("Text ist zu lang", 413);
    const entry = { body: "", status: null, url: null, origin: ORIGIN, review: false, position: null, file: null, fileName: null, mime: null, ...fields,
      id: numbered(fields.id), parent: topics.get(folder)?.id ?? null, title: prefix(title, TITLE).trim() || "Ohne Titel" };
    items.push(entry);
    entries.set(file, entry);
    return entry;
  };
  const addNote = (note, folder, otherwise, usual) => {
    const { file, properties } = note, kind = KNOWN_KINDS.includes(properties.astwerk_kind) ? properties.astwerk_kind : usual;
    const details = noteDetails(properties, kind), foreign = foreignBlocks(note, kind, details);
    for (const { key } of foreign) report.properties.add(key);
    const body = withProperties(noteBody(note), foreign);
    const stated = (key) => (typeof properties[key] === "string" ? properties[key].trim() : ""), status = stated("astwerk_status");
    const entry = add(file, folder, stated("title") || otherwise, { id: whole(properties.astwerk_id), body, kind, status: hadStatus(kind) ? (STATUS.includes(status) ? status : "open") : null,
      url: validUrl(properties.url) ? properties.url : null, origin: prefix(stated("astwerk_origin"), 200) || ORIGIN, review: stated("astwerk_review") === "true",
      position: whole(properties.astwerk_position), ...details });
    sources.set(entry, { ...note, foreign: new Set(foreign) });
    report.notes++;
    return entry;
  };
  for (const [folder, note] of [...folders].sort(([a], [b]) => fromTheTop(a, b))) {
    const above = folderOf(folder), title = basename(folder);
    if (!note) report.topics++;
    topics.set(folder, note ? addNote(note, above, title, "topic") : add(folder, above, title, { kind: "topic" }));
  }
  for (const note of notes.values()) if (!entries.has(note.file)) addNote(note, folderOf(note.file), basename(note.file, extname(note.file)), "document");

  const text = (file) => (all.has(`${META}/${file}`) ? importedText(all.get(`${META}/${file}`).read()) : "");
  const { title, astwerk_branches: cut } = parseNote(text("Projekt.md")).properties, project = { name: (typeof title === "string" && title.trim()) || name };
  if (cut !== undefined) {
    const raw = text("Verzweigungen.json");
    const invalid = () => { throw new UserError("Die Verzweigungen des Markdown-Exports fehlen oder sind beschädigt.", 415); };
    if (bodyHash(raw) !== cut) invalid();
    let edges;
    try { edges = JSON.parse(raw); } catch { invalid(); }
    if (!Array.isArray(edges)) invalid();
    for (const edge of edges) {
      if (!Number.isSafeInteger(edge?.id) || !Number.isSafeInteger(edge.parent) || typeof edge.path !== "string" || typeof edge.above !== "string") invalid();
      const entry = entries.get(edge.path), above = entries.get(edge.above);
      // A note moved by the user belongs to its new folder. Never guess by title.
      if (entry?.id === edge.id && entry.parent === null && above?.id === edge.parent) entry.parent = above.id;
      else warn(edge.path, "Verzweigung wurde verschoben oder entfernt");
    }
  }
  for (const [key, file, most] of [["vision", "Vision.md", 16_000], ["scratchpad", "Kritzelblock.md", 100_000]]) {
    const value = text(file), where = `${META}/${file}`;
    if (value.length > TEXT) { others.push(where); warn(where, "zu lang für einen Eintrag, als Datei übernommen"); }
    else if (value.length > most) { add(where, "", basename(file, ".md"), { kind: "document", body: value }); warn(where, "zu lang für das Feld, als Dokument übernommen"); }
    else if (value) project[key] = value;
  }

  const contents = {};
  for (const file of others) {
    await rest();
    const { size: bytes, read } = all.get(file), called = basename(file);
    if (bytes > largest) {
      if (owners.has(file)) report.damaged.push(file);
      report.skipped.push(`${file}: größer als ${Math.floor(largest / MiB)} MiB`);
      continue;
    }
    const content = read();
    let type;
    try { type = identify(content, { name: called }); } catch (error) {
      if (owners.has(file)) report.damaged.push(file);
      report.skipped.push(`${file}: ${error instanceof UserError ? error.message : "nicht lesbar"}`);
      continue;
    }
    const attachment = { file: hash("sha256", content), fileName: type.name, mime: type.mime };
    if (owners.get(file)?.some(({ properties }) => {
      const expected = properties.astwerk_file_sha256 ?? legacy.get(whole(properties.astwerk_id));
      return expected !== undefined && expected !== attachment.file;
    })) {
      report.damaged.push(file);
      continue;
    }
    contents[attachment.file] = read;
    for (const note of owners.get(file) ?? []) {
      const stored = note.properties.astwerk_filename;
      Object.assign(entries.get(note.file), attachment, typeof stored === "string" && { fileName: basename(stored) || type.name });
    }
    if (owners.has(file)) continue;
    if (type.name !== called) warn(file, `als ${type.name} übernommen (Endung angepasst)`);
    add(file, folderOf(file), basename(file, extname(file)), { kind: type.category === "image" ? "source" : "document", ...attachment });
    report.attachments++;
  }

  // Relations an export states, exactly; then links in texts it did not write, unless the two are connected already.
  const links = [], known = new Set(), pairs = new Set(), pair = (a, b) => `${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`;
  const connect = (from, to, relation) => {
    const key = `${from.id}>${to.id}:${relation}`;
    if (from === to || known.has(key)) return;
    known.add(key);
    pairs.add(pair(from, to));
    links.push({ from: from.id, to: to.id, relation });
  };
  const target = (link, from) => { const entry = entries.get(resolve(link, from)); if (!entry) report.unresolved.add(link); return entry; };
  for (const [entry, { file, properties }] of sources) for (const relation of KNOWN_RELATIONS)
    for (const link of [properties[`astwerk_${relation}`] ?? []].flat().flatMap(wikilinks)) { const to = target(link, file); if (to) connect(entry, to, relation); }
  for (const [entry, { file, properties, body, blocks, foreign }] of sources) {
    await rest();
    const written = noteBody({ properties, body }), untouched = properties.astwerk_body === bodyHash(splitProperties(written).body);
    for (const link of references(written)) { const to = target(link, file); if (to && !untouched && !pairs.has(pair(entry, to))) connect(entry, to, "relates"); }
    const [next] = entry.certainty === "outdated" ? wikilinks(String(properties.astwerk_successor ?? "")) : [], successor = next && target(next, file);
    if (successor && successor !== entry) entry.successor = successor.id;
    else if (next) {
      // Keep the original property, including the path and any alias.
      if (successor === entry) report.unresolved.add(next);
      report.properties.add("astwerk_successor");
      if (blocks.some(block => block.key === "astwerk_successor" && !foreign.has(block))) {
        const { body: plain } = foreign.size ? splitProperties(entry.body) : entry;
        const isSuccessor = block => block.key === "astwerk_successor";
        const restored = withProperties(plain, blocks.filter(block => isSuccessor(block) || foreign.has(block)));
        if (restored.length <= TEXT) entry.body = restored;
        else {
          const note = { id: numbered(), parent: entry.id, kind: "note", title: prefix(`Hinweis · ${entry.title}`, TITLE),
            body: withProperties("", blocks.filter(isSuccessor)), origin: entry.origin, review: entry.review };
          if (note.body.length > TEXT) throw new UserError("Text ist zu lang", 413);
          items.push(note);
          connect(entry, note, "relates");
          report.notes++;
        }
      }
    }
  }
  report.links = links.length;

  let todos;
  if (all.has(`${META}/todos.json`)) try {
    const bytes = all.get(`${META}/todos.json`).read();
    if (alpha()) checkJsonValues(bytes);
    const { folders: lists, assignments } = JSON.parse(importedText(bytes)), left = new Set(lists.map(({ id }) => id)), tasks = new Set(items.filter(({ kind }) => kind === "task").map(({ id }) => String(id)));
    // Tasks and folders that were taken out of the vault must not stop the import.
    const kept = { folders: lists, assignments: Object.fromEntries(Object.entries(assignments).filter(([task]) => tasks.has(task)).map(([task, list]) => [task, list.filter((id) => left.has(id))])) };
    importTodos(kept, new Map(items.map(({ id }) => [id, id])), items);
    todos = kept;
  } catch (error) {
    if (error.status === 415) throw error;
    report.skipped.push(`${META}/todos.json: keine gültige To-do-Datei`);
  }

  // Unplaced siblings are ordered by creation ID. Allocate new IDs in that
  // order, leaving newly authored notes in their original relative order.
  if (own) items.sort((a, b) => (stated.has(a.id) ? a.id : Infinity) - (stated.has(b.id) ? b.id : Infinity));

  // An exported project may be empty; a folder from elsewhere with nothing in it is a mistake.
  if (!items.length && !project.vision && !project.scratchpad && !own) throw new UserError("Der Ordner enthält nichts, was importiert werden kann.");
  for (const list of ["properties", "unresolved", "ambiguous"]) report[list] = [...report[list]].sort();
  return { data: { format: "astwerk", version: 1, project, items, links, files: contents, ...(todos && { todos }) }, report };
}

export const copiesIn = (files) => files.filter((file) => file.path.startsWith(`${META}/`) && isCopy(file.path));
/** The project exactly as it was exported, from the copy beside its notes. A large one leaves its attachments in the folder; they are read one at a time. */
export function readCopy(files, { largest = Infinity, longest = 512 * MiB } = {}) {
  const [copy, another] = copiesIn(files), damaged = () => new UserError("Die Astwerk-Kopie ist beschädigt.", 415);
  if (!copy || another) throw new UserError("Der Ordner enthält keine eindeutige Astwerk-Kopie für eine exakte Wiederherstellung.", 415);
  if (copy.size > longest) throw new UserError(`Die Astwerk-Kopie ist größer als ${Math.floor(longest / MiB)} MiB. Bitte ohne exakte Wiederherstellung importieren oder auf dem eigenen Rechner mit astwerk import-markdown --exact.`, 413);
  const bytes = copy.read();
  if (alpha()) checkJsonValues(bytes);
  let data;
  try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw damaged(); }
  if (data?.format !== "astwerk" || data.version !== 1 || !Array.isArray(data.items) || !Array.isArray(data.links)) throw new UserError("Keine Astwerk-Exportdatei (Version 1)");
  const { project, items, links, files: contents = {}, fileRefs = {} } = data;
  if (![project, contents, fileRefs, ...items, ...links].every(isObject) || typeof project.name !== "string") throw damaged();
  const byPath = new Map(files.map((file) => [file.path.normalize("NFC"), file]));
  for (const [sha, ref] of Object.entries(fileRefs)) {
    if (typeof ref !== "string" || !ref.isWellFormed() || ref.includes("\0")) throw damaged();
    const file = byPath.get(ref.normalize("NFC"));
    if (!/^[a-f0-9]{64}$/.test(sha) || !file) throw new UserError(`Anhang ${ref} fehlt im Ordner.`, 415);
    if (file.size > largest) throw new UserError(`Anhang ${ref} ist zu groß.`, 413);
    contents[sha] = file.read;
  }
  const topics = items.filter(({ kind }) => kind === "topic").length;
  return { data: { ...data, files: contents }, report: { notes: items.length - topics, topics, attachments: Object.keys(contents).length, links: links.length, hidden: 0, skipped: [], properties: [], unresolved: [], ambiguous: [],
    warnings: ["Exakte Wiederherstellung aus der Astwerk-Kopie: Änderungen an den Markdown-Dateien werden nicht übernommen."] } };
}
