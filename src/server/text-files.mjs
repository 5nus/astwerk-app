// Text files a person writes in on the board. Saving replaces the attachment;
// the file before it stays in the history.
import { blobSize, readBlob } from "./blobs.mjs";
import { saveFile } from "./capture.mjs";
import { UserError, conflict, missing } from "./errors.mjs";
import { category, isTable, tableText } from "./file-types.mjs";
import { item as itemOf } from "./items.mjs";
import { MiB } from "./limits.mjs";
import { tableBreaks } from "./tables.mjs";
import { text as checkedText } from "./values.mjs";

const LIMIT = 2 * MiB, MARK = "\ufeff";
const tooLarge = () => new UserError("Die Datei ist zu groß zum Bearbeiten. Bitte das Original herunterladen.", 413);
const plain = (text) => text.replace(/\r\n?/g, "\n");

function open(db, id) {
  const item = itemOf(db, id);
  if (!item.file) throw missing(`Eintrag #${item.id} hat keinen Dateianhang.`);
  if (category(item.mime ?? "") !== "text" || item.mime === "image/svg+xml") throw new UserError("Nur Textdateien lassen sich hier bearbeiten.", 415);
  if (blobSize(db, item.file) > LIMIT) throw tooLarge();
  const bytes = readBlob(db, item);
  let text, unicode = true;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { unicode = false; text = isTable(item.mime) ? tableText(bytes) : null; }
  if (text === null || text.includes("\0")) throw new UserError("Der Text dieser Datei ist nicht lesbar.", 415);
  // Spreadsheet programs know UTF-8 by its mark, so a table converted to it gets one.
  return { item, unicode, marked: !unicode || text.startsWith(MARK), endings: text.match(/\r\n?|\n/g) ?? [], text: plain(text.startsWith(MARK) ? text.slice(1) : text) };
}
export function readTextFile(db, id) {
  const { item, text, unicode } = db.read(() => open(db, id));
  return { text, file: item.file, ...(!unicode && { conversion: "windows-1252" }) };
}
function withEndings(before, next, mime, endings) {
  const first = endings[0] ?? "\n";
  if (endings.every(end => end === first)) return next.replaceAll("\n", first);
  const ambiguous = () => new UserError("Gemischte Zeilenumbrüche. Bitte die Datei extern bearbeiten und neu anhängen.", 409);
  if (isTable(mime)) {
    const old = tableBreaks(before, mime), changed = tableBreaks(next, mime);
    if (!old || !changed || old.separator !== changed.separator || old.roles.length !== endings.length) throw ambiguous();
    const types = [new Set(), new Set()];
    endings.forEach((end, i) => types[old.roles[i]].add(end));
    // Only extrapolate when every row and every in-cell break agrees.
    if (types.every(set => set.size === 1)) {
      const byRole = types.map(set => set.values().next().value);
      let at = 0;
      return next.replaceAll("\n", () => byRole[changed.roles[at++]]);
    }
    if (old.roles.some((role, i) => changed.roles[i] !== role)) throw ambiguous();
  }
  if ((next.match(/\n/g)?.length ?? 0) !== endings.length) throw ambiguous();
  let at = 0;
  return next.replaceAll("\n", () => endings[at++]);
}
/** `file` names the version the text was written on. Line ends and byte order mark stay as they were. */
export function saveTextFile(db, id, { text, file }) {
  if (typeof text !== "string" || typeof file !== "string") throw new UserError("text und file fehlen.");
  if (text.length > LIMIT) throw tooLarge();
  checkedText(text, "Text", LIMIT);
  return db.write(() => {
    const { item, marked, endings, text: before } = open(db, id), next = plain(text);
    if (item.file !== file) throw conflict("Die Datei wurde inzwischen geändert.", item.item_revision, { id: item.id, project: item.project });
    if (next === before) return item;
    if (!next.trim()) throw new UserError("Die Datei ist leer.");
    const bytes = Buffer.from((marked ? MARK : "") + withEndings(before, next, item.mime, endings));
    if (bytes.length > LIMIT) throw tooLarge();
    return saveFile(db, item.project, { name: item.fileName, mime: item.mime, bytes, replace: item.id }, { limit: LIMIT, upload: false });
  });
}
