// The process behind reader.mjs: opens stored files, one task after the other.
import { readBlob } from "./blobs.mjs";
import { UserError } from "./errors.mjs";
import { textOf } from "./file-text.mjs";
import { DOCX, PPTX, XLSX, category, isTable, tableText } from "./file-types.mjs";
import { openOffice } from "./office.mjs";
import * as pdf from "./pdf.mjs";
import { embedded, sizeOf, thumbnail } from "./pictures.mjs";
import { openWorkbook } from "./sheets.mjs";
import { openSlides } from "./slides.mjs";
import { csvOf, openSheets, openTable } from "./tables.mjs";
import { openWord } from "./word.mjs";
import { prefix } from "../shared/unicode.mjs";

const LONGEST = 200_000;
function excerpt(text, offset, budget) {
  if (text.codePointAt(offset - 1) > 0xffff) throw new UserError("Der Textanfang liegt innerhalb eines Zeichens. Bitte den angegebenen offset verwenden.");
  const window = text.slice(offset, offset + budget + 2);
  // One grapheme can exceed an entire response. Then advance by complete
  // code points instead of asking the client for the same offset forever.
  return prefix(window, budget) || window.slice(0, window.codePointAt(budget - 1) > 0xffff ? budget - 1 : budget);
}
const isPdf = (mime) => mime === "application/pdf";
/** How the content of a file is read, once it is asked for. */
function contentOf({ bytes, mime, office, book }) {
  if (mime === DOCX) return openWord(office);
  if (mime === PPTX) return openSlides(office);
  if (mime === XLSX) return openSheets(book);
  if (isTable(mime)) return openTable(bytes, mime);
  const model = { kind: category(mime), ...(category(mime) === "image" && sizeOf(bytes)) };
  return () => model;
}

/** The file opened last stays open: the next task is often about another page or window of it. */
let open = null;
async function opened({ files, sha, mime }) {
  if (open?.sha === sha && open.mime === mime) return open;
  const before = open;
  open = null;
  await before?.close?.();
  const bytes = readBlob({ files }, { file: sha }), file = { sha, mime, bytes, size: bytes.length };
  if (isPdf(mime)) Object.assign(file, await pdf.openPages(bytes), { bytes: null });
  else if (mime === XLSX) { file.book = openWorkbook(bytes); file.office = file.book.office; }
  else if (mime === DOCX || mime === PPTX) file.office = openOffice(bytes);
  return (open = file);
}

const TASKS = {
  async extract({ files, sha, id, mime, offset, budget, originalLimit, from, size, expected }) {
    // Verify the whole file even for a requested byte range. Only the
    // bounded reply, never the input batch, crosses back to the board.
    const bytes = readBlob({ files }, { id, file: sha });
    if (bytes.length !== expected) throw new UserError("Die Datei wurde während des Lesens geändert.", 409);
    if (from !== undefined) return { base64: bytes.subarray(from, from + size).toString("base64") };
    const base64 = bytes.length <= originalLimit ? bytes.toString("base64") : undefined;
    if (!budget) return { base64 };
    const found = await textOf(bytes, mime);
    if (!found?.text) return { base64, found: found && { ...found, blank: true } };
    const { text, pages, error } = found;
    return { base64, found: { text: excerpt(text, offset, budget), length: text.length, blank: !text.trim(), pages, error } };
  },
  async model(task) {
    const file = await opened(task);
    return { mime: file.mime, size: file.size, ...(file.document ? await pdf.modelOf(file.document) : (file.read ??= contentOf(file))(task)) };
  },
  texts: async (task) => pdf.textsOf((await opened(task)).document),
  marks: async (task) => pdf.marksOf((await opened(task)).document, task),
  layer: async (task) => pdf.layerOf((await opened(task)).document, task),
  csv: async (task) => csvOf((await opened(task)).book, task.sheet),
  /** Of a plain text only the beginning is decoded, however long the file is. */
  async text({ files, sha, mime }) {
    const bytes = readBlob({ files }, { file: sha }), limit = LONGEST * 4;
    const { text = null, pages = null, error = null } = category(mime) === "text"
      ? { text: isTable(mime) ? tableText(bytes, limit) : new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, limit), { stream: bytes.length > limit }) }
      : (await textOf(bytes, mime)) ?? {};
    if (text === null && isTable(mime)) throw new UserError("Die Tabelle enthält ungültige Textdaten.", 415);
    return { text: text === null ? null : excerpt(text, 0, LONGEST), pages, error, truncated: (text?.length ?? 0) > LONGEST };
  },
  async picture(task) {
    const { bytes, files, sha, mime, part, width } = task;
    if (part) return thumbnail(embedded((await opened(task)).office, part), width);
    if (isPdf(mime)) return pdf.pictureOf((await opened(task)).document, task);
    return thumbnail(bytes ? Buffer.from(bytes) : readBlob({ files }, { file: sha }), width);
  },
};
const failure = ({ op, mime }) => (op === "picture" ? new UserError("Die Vorschau konnte nicht erstellt werden (Datei beschädigt oder nicht unterstützt).", 422)
  : new UserError(isPdf(mime) ? "Das PDF ist beschädigt oder verschlüsselt." : "Die Datei ist beschädigt oder wird nicht unterstützt.", 415));

// The board may have died between fork and installation of a parent death
// signal. Check before accepting even the first queued document.
if (!process.connected || String(process.ppid) !== process.env.ASTWERK_READER_PARENT) process.exit(0);
process.once("disconnect", () => process.exit(0));
process.on("message", async (task) => {
  let answer;
  try { answer = { value: await TASKS[task.op](task) }; } catch (error) {
    const { message, status, code } = error instanceof UserError ? error : failure(task);
    answer = { error: [message, status, code] };
  }
  process.send(answer);
});
