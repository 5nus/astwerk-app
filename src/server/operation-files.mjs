// Files in the calls of AI applications: how they come in, how their content
// goes out, and what is said about each of them.
import { createHash } from "node:crypto";
import path from "node:path";
import { blobSize } from "./blobs.mjs";
import { attach, saveFile } from "./capture.mjs";
import { describeForAI, fileDescription } from "./descriptions.mjs";
import { changeProject } from "./changes.mjs";
import { text as checkedText } from "./values.mjs";
import { UserError, checkItem, missing } from "./errors.mjs";
import { MAX_FILE, MAX_INLINE, MAX_UPLOAD, decodeBase64, readLocalFile, takeUpload } from "./file-input.mjs";
import { readFile } from "./reader.mjs";
import { ACCEPTED, category } from "./file-types.mjs";
import { descendants, items as itemsOf } from "./items.mjs";
import { MiB, alpha } from "./limits.mjs";
import { array, choice, flag, id, input, label, nullable, number, projectRef, revision, token } from "./schema.mjs";

export const MAX_IMAGE = 3_600_000;
const MAX_TEXT = 60_000, MAX_EMBEDDED = 5 * MiB;
export const fileUri = (entry) => `astwerk://items/${entry}/file`;
export const localPath = { type: "string", minLength: 2, maxLength: 4096, description: `Nur lokal (Claude Code u. a.): absoluter Pfad einer Datei auf diesem Rechner, bis ${MAX_FILE / MiB} MiB. Versteckte Ordner sind gesperrt.` };
export const contentFields = {
  text: { type: "string", maxLength: MAX_INLINE, description: "Inhalt als Text (Markdown, CSV, JSON, SVG …), UTF-8" },
  base64: { type: "string", maxLength: Math.ceil(MAX_INLINE / 3) * 4 + 200, description: `Binärinhalt als Base64 (höchstens ${(MAX_INLINE / 1e6).toFixed(1)} MB). Kostet viele Tokens: nur für kleine Dateien.` },
};

/** The bytes of { text | base64 | upload | path }. */
export function bytesOf(c, project, { text, base64, upload, path: file }, limit) {
  if (text !== undefined) return Buffer.from(checkedText(text, "Text", MAX_INLINE), "utf8");
  if (base64 !== undefined) return decodeBase64(base64, MAX_INLINE);
  if (upload !== undefined) return takeUpload(c.db, c.identity.connection, upload, project);
  if (!c.localFiles) throw new UserError("Lokale Pfade sind nur bei einer lokalen Verbindung erlaubt.");
  return readLocalFile(file, { roots: c.roots, closed: c.db.dir, limit });
}
export const nameOf = ({ name, path: file }) => name ?? (file && path.basename(file));

// ── In ──────────────────────────────────────────────────────

/** Every file goes below a topic of a project the caller may write, or replaces an attachment there. */
function targetOf(c, value, parent, files) {
  const project = c.project(value, true), replaced = new Set();
  if (parent != null && c.item(parent, true).project !== project) throw new UserError("Das Thema gehört zu einem anderen Projekt.");
  for (const { replace, expected_revision: expected } of files) {
    if (replace === undefined) {
      if (parent === undefined) throw new UserError("parent fehlt: Neue Dateien brauchen die ID des Themas, an das sie gehören (inspect_project view=structure), oder null, wenn sie das ganze Projekt betreffen.");
      continue;
    }
    const old = c.item(replace, true);
    checkItem(old, expected);
    if (replaced.has(old.id)) throw new UserError("Anhang mehrfach angegeben.");
    replaced.add(old.id);
    if (old.project !== project) throw new UserError(`Eintrag #${replace} gehört zu einem anderen Projekt.`);
    if (!old.file) throw new UserError(`Eintrag #${replace} hat keinen Dateianhang, der ersetzt werden kann.`);
  }
  return project;
}
/** What a model needs to know of a stored file. */
function describe(db, entry, byId) {
  const topics = [];
  for (let above = byId.get(entry.parent); above; above = byId.get(above.parent)) topics.unshift(`[#${above.id}] ${above.title}`);
  return { ...describeForAI(entry), id: entry.id, item_revision: entry.item_revision, title: entry.title, name: entry.fileName, mime: entry.mime, size: blobSize(db, entry.file), sha256: entry.file, topic: topics.join(" › "), updated: entry.updated };
}
const mapOf = (entries) => new Map(entries.map((entry) => [entry.id, entry]));

/** Stores files as one step that can be taken back. `file`: { name, title, mime_type, bytes, replace, upload }. */
function store(c, project, parent, files, mode, summary) {
  const { db, actor, changes } = c, by = { actor, review: true };
  if (mode === "import" && files.some(({ replace }) => replace)) throw new UserError("Import kann keinen Anhang ersetzen.");
  const { entries, undo_token, revision: now } = changeProject(db, project, undefined, () => {
    const before = mapOf(itemsOf(db, project));
    const stored = files.flatMap(({ name, title, description, mime_type: mime, bytes, replace, upload }) => (mode === "import" ? attach(db, project, { name, mime, bytes, parent, description }, by)
      : [saveFile(db, project, { name, title, mime, bytes, parent, replace, description, origin: actor }, { ...by, limit: upload ? MAX_UPLOAD : MAX_FILE })]));
    for (const entry of stored) {
      if (before.has(entry.id)) changes.updated.push({ before: before.get(entry.id), after: entry });
      else changes.created.push(entry);
    }
    const all = new Map([...before, ...mapOf(stored)]);
    return { entries: stored.map((entry) => ({ ...summary(entry), ...(entry.file && describe(db, entry, all)), ...(before.has(entry.id) && { replaced: true }) })) };
  });
  return entries.map((entry) => ({ ...entry, undo_token, revision: now }));
}

const sources = (local) => ["text", "base64", ...(local ? ["path"] : []), "upload"];
const saveInput = (local) => input(["project", "files"], {
  project: projectRef, parent: { ...nullable(id), description: "Thema (Eintrags-ID) oder null für die Projektebene. Pflicht für neue Dateien." },
  mode: { ...choice("attachment", "import"), description: "import verwendet die Regeln des Boards für Markdown, Text, CSL-JSON und BibTeX." },
  files: array({ type: "object", additionalProperties: false, properties: {
    name: { ...label(280), description: "Dateiname mit Endung, z. B. entwurf.png oder bericht.md (bei path standardmäßig der Name der Datei)" }, title: { type: "string", maxLength: 500, description: "Titel des Eintrags: was zu sehen ist oder worum es geht. Ohne Angabe steht dort der Dateiname." },
    description: fileDescription, mime_type: { type: "string", maxLength: 200 }, expected_revision: revision, replace: { ...id, description: "Optional: ID eines Eintrags mit Anhang, dessen Datei ersetzt wird" }, ...contentFields, upload: token, ...(local && { path: localPath }),
  }, oneOf: sources(local).map((source) => ({ required: [source] })) }, 10, 1),
});
const saveDescription = (local) => `Speichert eine oder mehrere Dateien dauerhaft in Astwerk, jeweils als Eintrag unter dem Thema parent, oder ersetzt mit replace den Anhang eines vorhandenen Eintrags (Eintrag und Ort bleiben). Jede Datei braucht eine description, auch beim Ersetzen. Je Datei genau eine Quelle: ${sources(local).join(", ")}. Erlaubt: ${ACCEPTED}. Astwerk prüft den tatsächlichen Dateityp. Nur für Dateien, die die Person hier haben will. Zeigt ein Screenshot, was zu tun ist, gehört der Wunsch in eine Aufgabe und das Bild an dasselbe Thema; verbinde beide mit link_items (relates). ${local ? "Für vorhandene Dateien den freigegebenen Originalpfad verwenden." : "Für Chat-Anhänge das native Dateiwerkzeug verwenden, falls angeboten. Keine Vorschauen oder erfundenen Base64-Daten einsetzen."}`;
export const saveFiles = (summary) => ({
  description: saveDescription(false), input: saveInput(false), variant: ({ localFiles }) => (localFiles ? { description: saveDescription(true) + " Über stdio höchstens 40 MiB pro JSON-Nachricht. Größere Mengen aufteilen.", input: saveInput(true) } : null),
  run(c, { project: value, parent, files, mode }) {
    const project = targetOf(c, value, parent, files);
    return store(c, project, parent, files.map((file) => ({ ...file, name: nameOf(file), bytes: bytesOf(c, project, file) })), mode, summary);
  },
});

/** Files a chat app hands over beside the call, without the model writing out their bytes (MCP files draft). */
export const inlineFiles = (summary) => ({
  name: "save_mcp_files", title: "Originaldateien aus dem Chat speichern", description: `Nur auf ausdrücklichen Wunsch. Je Datei description zu Inhalt und Themenbezug angeben. Die Anwendung übergibt die Originaldateien direkt, insgesamt bis ${MAX_INLINE} Bytes. Erlaubt: ${ACCEPTED}.`,
  input: input(["project", "parent", "files"], { project: projectRef, parent: nullable(id), files: array({ type: "object", "x-mcp-file": { maxSize: MAX_INLINE }, required: ["id", "mimeType", "size"], additionalProperties: false, properties: {
    id: label(128), description: fileDescription, name: { type: "string" }, mimeType: { type: "string" }, size: number(0, MAX_INLINE),
    digest: { type: "object", required: ["algorithm", "value"], properties: { algorithm: { const: "sha-256" }, value: { type: "string" } } }, data: { type: "string", maxLength: Math.ceil(MAX_INLINE / 3) * 4 },
  } }, 10, 1) }),
  run(c, { project: value, parent, files }) {
    const project = targetOf(c, value, parent, files);
    if (new Set(files.map((file) => file.id)).size < files.length) throw new UserError("Doppelte Datei-ID.");
    if (files.reduce((sum, { size }) => sum + size, 0) > MAX_INLINE) throw new UserError("Gesamtgröße der Dateien überschritten.", 413);
    return store(c, project, parent, files.map(({ name, description, mimeType: mime_type, size, digest, data }) => {
      if (!size) throw new UserError("Die Datei ist leer.");
      if (data === undefined) throw new UserError("Die Anwendung muss die Originalbytes inline übermitteln.");
      const bytes = Buffer.from(data, "base64");
      if (bytes.length !== size || bytes.toString("base64") !== data) throw new UserError("Dateigröße oder Kodierung stimmt nicht.");
      if (digest && createHash("sha256").update(bytes).digest("base64url") !== digest.value) throw new UserError("SHA-256 der Datei stimmt nicht.");
      return { name, description, mime_type, bytes };
    }), undefined, summary);
  },
});

// ── Out ─────────────────────────────────────────────────────

export const listFiles = {
  description: "Listet gespeicherte Dateien eines Projekts (ID, Name, Typ, Größe, SHA-256, Thema), optional nur unterhalb eines Themas (within).",
  input: input(["project"], { project: projectRef, within: { ...id, description: "Optional: nur Dateien unterhalb dieses Eintrags" } }),
  run(c, { project: value, within }) {
    const project = c.project(value);
    if (within !== undefined && c.item(within).project !== project) throw new UserError("within gehört zu einem anderen Projekt");
    const entries = itemsOf(c.db, project), byId = mapOf(entries), branch = within && new Set([within, ...descendants(c.db, within)]), files = entries.filter((entry) => entry.file && (!branch || branch.has(entry.id)));
    c.track(project, files.map((entry) => entry.id));
    return files.map((entry) => describe(c.db, entry, byId));
  },
};

const say = (text) => ({ type: "text", text });
function textBlock({ id: entryId, mime }, found, offset) {
  const kind = category(mime ?? "");
  if (!found) return say("Für diesen Dateityp gibt es keine Textfassung.");
  const { text, pages, error, length, blank } = found;
  if (error) return say(error);
  if (blank) return say(kind === "pdf" ? "Die PDF enthält keinen Text (vermutlich ein Scan). Mit include_original=true die Originaldatei anfordern." : "Die Datei enthält keinen Text.");
  const end = offset + text.length, left = length - end, heading = kind === "text" ? "Inhalt" : `Extrahierter Text${pages ? ` (${pages} ${pages === 1 ? "Seite" : "Seiten"})` : ""}`;
  return say(`${heading}${offset ? ` ab Zeichen ${offset}` : ""}:\n\n${text}${left > 0 ? `\n\n[… ${left} weitere Zeichen: read_files mit ids=[${entryId}] und offset=${end}]` : ""}`);
}
export const readFiles = {
  description: `Liefert den Inhalt gespeicherter Dateien (IDs aus list_files, get_item oder search): Bilder als Bildinhalt (bis ${(MAX_IMAGE / 1e6).toFixed(1)} MB), Text, Markdown, CSV, JSON und SVG als Text, PDF und Office-Dokumente als extrahierter Text. Lange Texte seitenweise mit offset. include_original=true hängt zusätzlich die Originaldatei als eingebettete Ressource an (nicht jeder Client verarbeitet das).`,
  input: input(["ids"], { ids: array(id, 10, 1), offset: { ...number(0, 1e9), description: "Zeichen, ab denen Text geliefert wird (aus dem Hinweis eines vorherigen Aufrufs)" },
    byte_offset: { ...number(0, 1e9), description: "Liefert Originalbytes als Base64 in Abschnitten statt Vorschau; genau eine Datei." }, byte_limit: number(1, MiB), include_original: flag }),
  prepare(c, { ids, offset = 0, byte_offset: from, include_original: original }) {
    const { db } = c, wanted = [...new Set(ids)];
    if (alpha() && ids.length > 1) throw new UserError("Bitte eine Datei pro Aufruf lesen.", 413);
    if (from !== undefined && (wanted.length !== 1 || offset || original)) throw new UserError("Originalbytes separat für genau eine Datei anfordern.");
    // Freeze the authorized IDs and content hashes inside the snapshot.
    // The reader checks the bytes against those hashes one file at a time.
    const trees = new Map();
    return wanted.map((each) => {
      const entry = c.item(each), { project } = entry;
      if (!entry.file) throw missing(`Eintrag #${each} hat keinen Dateianhang.`);
      if (!trees.has(project)) trees.set(project, mapOf(itemsOf(db, project)));
      return describe(db, entry, trees.get(project));
    });
  },
  async run(c, { offset = 0, byte_offset: from, byte_limit: size = MiB / 2, include_original: original }, files, checkAccess) {
    const extract = ({ id, sha256: sha, mime, size: expected }, options) => {
      checkAccess();
      return readFile({ op: "extract", files: c.db.files, sha, id, expected, mime: mime ?? "", ...options }, c.db.dir);
    };
    if (from !== undefined) {
      const [info] = files, end = from + size, { base64 } = await extract(info, { from, size });
      return { content: [say(JSON.stringify({ ...info, byte_offset: from, next_byte_offset: end < info.size ? end : null, base64 }))] };
    }
    const content = [], budget = Math.max(4000, Math.floor(MAX_TEXT / files.length));
    let images = 0;
    for (const info of files) {
      const { id, mime } = info, image = category(mime ?? "") === "image";
      const originalLimit = image ? Math.min(MAX_IMAGE, 2 * MAX_IMAGE - images) : original ? MAX_EMBEDDED : -1;
      const { base64, found } = await extract(info, { offset, budget: image ? 0 : budget, originalLimit });
      content.push(say(`Datei #${id} „${info.name}“ · ${info.mime} · ${info.size} Bytes · SHA-256 ${info.sha256} · Thema: ${info.topic || "Projektebene"}\n`));
      if (!image) content.push(textBlock(info, found, offset));
      else if (base64 === undefined) content.push(say(`Das Bild ist für eine Werkzeugantwort zu groß (${info.size} Bytes). In Astwerk über das Board öffnen.`));
      else {
        images += info.size;
        content.push({ type: "image", data: base64, mimeType: mime });
      }
      if (original && !image) content.push(base64 === undefined ? say("Die Originaldatei ist größer als 5 MiB und wird nicht eingebettet.")
        : { type: "resource", resource: { uri: fileUri(id), mimeType: mime, blob: base64 } });
    }
    return { content };
  },
};
