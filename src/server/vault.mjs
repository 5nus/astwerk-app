// A project as a folder of Markdown notes that Obsidian opens as a vault.
// Entries with others below them become a folder with a note of the same name,
// attachments go to Anhänge/, what belongs to the project itself to _Astwerk/.
// Astwerk's own fields travel as properties named `astwerk_…`, links between
// entries as wikilinks among them, so the texts stay as they were written.
import path from "node:path";
import { APPENDIX, bodyHash, foreignBlocks, frontmatter, parseNote, splitProperties, stripAppendix, withProperties } from "./notes.mjs";
import { taskFolders, taskTopics } from "../shared/task-topics.mjs";
import { branches } from "../shared/tree.mjs";
import { KNOWN_RELATIONS } from "./former-kinds.mjs";

export const META = "_Astwerk", ATTACHMENTS = "Anhänge";
/** The project as Astwerk itself exports it, beside its notes; only an exact restore reads it. */
export const isCopy = (file) => /(^|\/)_Astwerk\/[^/]*\.astwerk\.json$/.test(file);
export { bodyHash };

const LONGEST = 180; // A file name may have 255 bytes, a number and the ending included.
/** The title as a name that Obsidian and every file system accept. */
export function noteName(title, fallback = "Ohne Titel") {
  const plain = title.normalize("NFC").replace(/[\p{Cc}\p{Cf}*"\\/<>:|?#^[\]\s]+/gu, " ").trim();
  // Decoding as a stream leaves out a character that was cut in half.
  const name = new TextDecoder().decode(Buffer.from(plain).subarray(0, LONGEST), { stream: true }).replace(/^[. ]+|[. ]+$/g, "");
  return /^(__MACOSX|con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name || fallback;
}
/** Gives out every name once per folder: "Name", "Name (2)", … `same` says which names count as one. */
export function namer(same = (name) => name.toLowerCase()) {
  const taken = new Set(), next = new Map();
  return (folder, name, extension = "", note = false) => {
    const key = (each) => same(`${folder}${each}${extension}`), first = key(name);
    let unique = name, n = next.get(first) ?? 2;
    // A folder must not occupy the file name of a sibling note or vice versa.
    while (taken.has(key(unique)) || (note && taken.has(key(unique + ".md")))) unique = `${name} (${n++})`;
    next.set(first, n);
    taken.add(key(unique));
    if (note) taken.add(key(unique + ".md"));
    return unique;
  };
}

const wikilink = (file, title) => {
  const target = file.replace(/\.md$/, "");
  return path.posix.basename(target) === title ? `[[${target}]]` : `[[${target}|${title.replace(/[[\]|\p{Cc}]/gu, " ")}]]`;
};
/** What `[[target]]`, `[[target|text]]` and `[[target#heading]]` point to. */
export const wikilinks = (text) => Array.from(text.matchAll(/\[\[([^[\]|#^\n]+)(?:[#^][^[\]|\n]*)?(?:\|(?:(?!\[\[)[^\]\n])*)?\]\]/g), ([, target]) => target.trim()).filter(Boolean);

const ABOUT = (name) => `Dieser Ordner enthält das Astwerk-Projekt „${name}“ als Markdown.

- Jede Markdown-Datei ist ein Eintrag, Ordner bilden die Themenstruktur.
- Art, Status, Adresse und Verbindungen stehen oben in den Eigenschaften jeder Datei.
- Dateien liegen in \`${ATTACHMENTS}/\`.
- Eigenschaften mit dem Präfix \`astwerk_\` liest Astwerk beim erneuten Import.
`;

/** The note of an entry. `own` holds its fields as properties, `extras` what is shown below the text to those who read it without Astwerk. */
function noteText({ body: whole }, own, extras) {
  const { body, lines } = splitProperties(whole);
  const write = (text, properties, more) => {
    const appendix = extras.length || text.includes(APPENDIX) ? extras.join("\n\n") : null;
    return frontmatter({ ...properties, astwerk_appendix: appendix === null ? null : bodyHash(appendix), astwerk_body: bodyHash(body) }, more) + text
      + (appendix === null ? "" : `\n\n${APPENDIX}\n${appendix}`);
  };
  if (lines.length) {
    // Properties from elsewhere return to the top, their dates in place of ours, unless the import would then read something else.
    const kept = new Set(parseNote(frontmatter({}, lines)).blocks.map(({ key }) => key));
    const properties = Object.entries(own).filter(([key]) => !(kept.has(key) && ["created", "updated"].includes(key)));
    const text = write(body, Object.fromEntries(properties), lines), read = parseNote(text);
    if (!properties.some(([key, value]) => value != null && kept.has(key)) && withProperties(stripAppendix(read.body), foreignBlocks(read)) === whole) return text;
  }
  return write(whole, own, []);
}

/** The to-do list for people; the import reads todos.json instead. */
function taskList({ list: tasks, folders, of }, link) {
  const filed = Map.groupBy(tasks.flatMap((task) => of(task.id).map((folder) => ({ folder, task }))), ({ folder }) => folder);
  const inside = Map.groupBy(folders, ({ parent }) => parent), out = ["# Aufgaben", ""];
  const list = (folder, name, depth) => {
    if (folder !== null) out.push(`${"#".repeat(Math.min(depth, 6))} ${name}`, "");
    for (const { task } of filed.get(folder) ?? []) out.push(`- [${task.status === "done" ? "x" : " "}] ${link(task.id)}${task.status === "active" ? " (in Arbeit)" : ""}`);
    out.push("");
  };
  if (filed.has(null)) list(null);
  for (const { entry, depth } of branches(inside)) list(entry.id, entry.name, depth + 1);
  return out.join("\n");
}

/** The files of a project's folder: { path, bytes }, or { path, sha } for an attachment. `data` is an export without its files. */
export function* vaultFiles({ exported, project, items: rows, links, todos }) {
  const items = rows.toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id), byId = new Map(items.map((item) => [item.id, item]));
  const below = Map.groupBy(items, ({ parent }) => (byId.has(parent) ? parent : null)), leaving = Map.groupBy(links, ({ from }) => from);
  const unique = namer(), notes = new Map(), attached = new Map();
  unique("", META); unique("", ATTACHMENTS);
  // Continue an exceptionally deep branch at the root before its paths
  // exceed filesystem limits. Markdown-only imports need the cut edges too.
  const paths = new Map([[null, ""]]), continuations = [];
  for (const { entry: { id, title }, parent } of branches(below)) {
    const original = paths.get(parent), folder = Buffer.byteLength(original) > 512 ? "" : original;
    const name = unique(folder, noteName(title), "", true), inner = `${folder}${name}/`;
    notes.set(id, below.has(id) ? `${inner}${name}.md` : `${folder}${name}.md`);
    if (below.has(id)) { unique(inner, name, "", true); paths.set(id, inner); }
    if (folder !== original) continuations.push({ id, path: notes.get(id), parent, above: notes.get(parent) });
  }
  for (const { file, fileName } of items) {
    if (!file || attached.has(file)) continue;
    const name = path.basename(fileName ?? "Datei"), [extension = ""] = /\.[a-z0-9]{1,16}$/i.exec(name) ?? [], small = extension.toLowerCase();
    attached.set(file, `${ATTACHMENTS}/${unique(`${ATTACHMENTS}/`, noteName(name.slice(0, name.length - extension.length), "Datei"), small)}${small}`);
    yield { path: attached.get(file), sha: file };
  }
  const link = (id) => wikilink(notes.get(id), byId.get(id).title);
  for (const item of items) {
    const file = attached.get(item.file), name = file && path.posix.basename(file), fields = item.metadata?.filter(({ value }) => value);
    const related = (leaving.get(item.id) ?? []).filter(({ to }) => notes.has(to));
    const mentioned = [...new Set(Array.from(item.body.matchAll(/\[#(\d+)\]/g), ([, id]) => Number(id)))].filter((id) => notes.has(id));
    yield { path: notes.get(item.id), bytes: Buffer.from(noteText(item, {
      title: item.title, astwerk_id: item.id, astwerk_kind: item.kind, astwerk_status: item.status, url: item.url,
      astwerk_file: file && wikilink(file, name), astwerk_file_sha256: item.file, astwerk_filename: file && name !== item.fileName ? item.fileName : null,
      astwerk_origin: item.origin, astwerk_review: item.review || null, astwerk_position: item.position,
      astwerk_bibliography: item.bibliography && JSON.stringify(item.bibliography), astwerk_metadata: fields?.length ? JSON.stringify(fields) : null,
      created: item.created, updated: item.updated,
      // Only a project that could not be converted on disk still has these marks.
      astwerk_certainty: item.certainty, astwerk_successor: notes.has(item.successor) ? link(item.successor) : null,
      ...Object.fromEntries(KNOWN_RELATIONS.map((relation) => [`astwerk_${relation}`, related.filter((each) => each.relation === relation).map(({ to }) => link(to))])),
    }, [file && `${/\.(png|jpe?g|gif|webp|svg|pdf)$/.test(file) ? "!" : ""}[[${file}]]`, mentioned.map((id) => `- #${id}: ${link(id)}`).join("\n")].filter(Boolean))) };
  }
  const meta = (name, text) => ({ path: `${META}/${name}`, bytes: Buffer.from(text) });
  const cut = continuations.length ? JSON.stringify(continuations) : null;
  yield meta("Projekt.md", frontmatter({ title: project.name, astwerk_format: "astwerk-vault", astwerk_version: 1, astwerk_branches: cut && bodyHash(cut), exported }) + ABOUT(project.name));
  if (project.vision) yield meta("Vision.md", project.vision);
  if (project.scratchpad) yield meta("Kritzelblock.md", project.scratchpad);
  if (cut) yield meta("Verzweigungen.json", cut);
  yield meta("todos.json", JSON.stringify(todos, null, 1));
  const tasks = items.filter(({ kind }) => kind === "task");
  if (tasks.length) {
    const entries = Array.from(branches(below), ({ entry }) => entry);
    const view = taskFolders(tasks, entries, null, taskTopics(items, links), todos, "Thema");
    yield meta("Aufgaben.md", taskList(view, link));
  }
}
