// What people see of a stored file: its content one window at a time, its
// text, its pages and pictures. A process of its own reads it (reader.mjs),
// and what it found is kept (cache.mjs), so turning back reads nothing again.
import { blobSize, readBlob } from "./blobs.mjs";
import { keptModel } from "./cache.mjs";
import { UserError, missing } from "./errors.mjs";
import { DOCX, PPTX, XLSX, category, isTable } from "./file-types.mjs";
import { MEDIA } from "./office-model.mjs";
import { sizeOf } from "./pictures.mjs";
import { readFile } from "./reader.mjs";
import { folded, searchable } from "../shared/quote.js";

/** Part of every key. A new number when what is kept changes its form. */
const FORM = 3;
/** A picture is asked for in the next of these widths, so that few of them are kept. */
const WIDTHS = [160, 320, 480, 640, 960, 1280, 1600, 2000];
export const widthOf = (width) => WIDTHS.find((step) => step >= (Number(width) || 640)) ?? WIDTHS.at(-1);
const HITS = 200, AROUND = 60, isPdf = ({ mime }) => mime === "application/pdf", isOffice = ({ mime }) => [DOCX, PPTX, XLSX].includes(mime);

const attached = (entry) => { if (!entry.file) throw missing(`Eintrag #${entry.id} hat keinen Dateianhang.`); };
const refuse = (message) => { throw new UserError(message, 415); };
const read = (db, { file: sha, mime }, task) => readFile({ ...task, sha, mime, files: db.files }, db.dir);
const kept = (db, entry, key, task) => keptModel(db.dir, `${FORM}:${entry.file}:${key}`, () => read(db, entry, task));
/** A number of a page as an address gives it. */
function pageOf(value) {
  const page = Math.floor(Number(value));
  if (!(page >= 1)) throw new UserError("page muss eine Seitenzahl ab 1 sein.");
  return page;
}

/** The content of a file. `sheet`, `offset` and `limit` choose the window. */
export async function documentModel(db, entry, { sheet, offset, limit }) {
  attached(entry);
  const { file } = entry, mime = entry.mime ?? "", kind = category(mime);
  // Of other files the size is enough, of a picture its beginning.
  if (!isPdf(entry) && !isOffice(entry) && !isTable(mime)) return { mime, size: blobSize(db, file), kind, ...(kind === "image" && sizeOf(readBlob(db, entry))) };
  const [first, from, count] = [sheet, offset, limit].map((value) => Number(value) || 0);
  return kept(db, entry, [mime, first, from, count].join(":"), { op: "model", sheet: first, offset: from, limit: count || undefined });
}
/** The text of a file, its beginning if it is very long. */
export async function readableText(db, entry) {
  const { file, mime } = entry;
  return !file || category(mime) === "image" ? { text: null, pages: null, error: null, truncated: false } : kept(db, entry, `${mime}:readable`, { op: "text" });
}

function searched(entry, query) {
  attached(entry);
  if (!isPdf(entry)) refuse("Nur PDF-Dateien lassen sich seitenweise durchsuchen.");
  return (query ?? "").slice(0, 200);
}
/** The pages of a PDF that contain a text, each with its first place. */
export async function searchPdf(db, entry, given) {
  const query = searched(entry, given), wanted = folded(searchable(query)), { pageCount, texts } = await kept(db, entry, "texts", { op: "texts" }), hits = [];
  let matches = 0, pages = 0;
  for (const [n, text] of wanted ? texts.entries() : []) {
    const lower = folded(text), first = lower.indexOf(wanted);
    if (first < 0) continue;
    let count = 0;
    for (let at = first; at >= 0; at = lower.indexOf(wanted, at + wanted.length)) count++;
    matches += count;
    // A few letters change their length in lower case; then that form is shown.
    const shown = lower.length === text.length ? text : lower, from = Math.max(0, first - AROUND), end = first + wanted.length, to = Math.min(shown.length, end + AROUND);
    if (pages++ < HITS) hits.push({ page: n + 1, count, before: `${from ? "… " : ""}${shown.slice(from, first)}`, match: shown.slice(first, end), after: `${shown.slice(end, to)}${to < shown.length ? " …" : ""}` });
  }
  return { query, pageCount, searchedPages: texts.length, hasText: texts.some(Boolean), hits, matches, pages };
}
/** Where a text stands on some pages, to mark it on their pictures. */
export async function markPdf(db, entry, given, list) {
  const query = searched(entry, given), pages = [...new Set((list ?? "").split(",").map(Number).filter((page) => Number.isInteger(page) && page >= 1))].slice(0, 8);
  if (!pages.length) throw new UserError("pages muss Seitenzahlen ab 1 nennen.");
  return { query, pages: await read(db, entry, { op: "marks", query, pages }) };
}
/** The text of one page of a PDF with its places, to select passages on its picture. */
export async function pageLayer(db, entry, value) {
  attached(entry);
  if (!isPdf(entry)) refuse("Nur PDF-Dateien haben eine Textebene.");
  const page = pageOf(value);
  return kept(db, entry, `layer:${page}`, { op: "layer", page });
}

/** One sheet of a workbook as CSV: { csv, name }. */
export async function sheetCsv(db, entry, sheet) {
  attached(entry);
  if (entry.mime !== XLSX) refuse("Als CSV lassen sich nur Excel-Arbeitsmappen speichern.");
  return read(db, entry, { op: "csv", sheet: Number(sheet) || 0 });
}

/** A small picture as { key, make }: of a picture itself, of a page of a PDF, or of a `part` inside an Office file. */
export function pictureOf(db, entry, { page, part, width }) {
  attached(entry);
  const { file, mime } = entry, wide = widthOf(width), picture = (of, task) => ({ key: `${FORM}:${file}:${of}:${wide}`, make: () => read(db, entry, { op: "picture", width: wide, ...task }) });
  if (part) {
    if (!isOffice(entry)) throw new UserError("Nur Word-, PowerPoint- und Excel-Dateien enthalten Bildteile.");
    if (!MEDIA.test(part)) throw new UserError("Unzulässiger Dokumentteil.");
    return picture(`part:${part}`, { part });
  }
  if (category(mime) === "image") return picture("image");
  if (!isPdf(entry)) refuse("Für diesen Dateityp gibt es keine Bildvorschau.");
  const number = pageOf(page ?? 1);
  return picture(`page:${number}`, { page: number });
}
