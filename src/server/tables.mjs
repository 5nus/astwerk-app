// Sheets of a workbook and files of separated values, a window of rows at a
// time, and one sheet as a file other programs open safely.
import { UserError, missing } from "./errors.mjs";
import { tableText } from "./file-types.mjs";
import { MiB } from "./limits.mjs";
import { after, propertiesOf, windowOf } from "./office-model.mjs";
import { cellsOf, columnIndex, linesOf, rowsOf } from "./sheets.mjs";
import { prefix } from "../shared/unicode.mjs";

const WINDOW = 200, WIDEST = 2000, COLUMNS = 200, CELLS = 20_000, TEXT = 2000, MERGES = 2000, READ = 20 * MiB, EXPORT = 30_000_000;
const cut = (text) => (text?.length > TEXT ? `${prefix(text.slice(0, TEXT + 2), TEXT)} …` : text);

/** The rows a request asks for, until there are enough of them or of their cells. `rowsFrom(offset)` reads them one by one. */
function filled(request, count, rowsFrom) {
  const { offset, limit } = windowOf(request, WINDOW, WIDEST), rows = [];
  let cells = 0;
  if (offset < count) for (const row of rowsFrom(offset)) {
    rows.push(row);
    cells += row.cells.length;
    if (rows.length === limit || cells >= CELLS) break;
  }
  return { offset, limit, nextOffset: after(offset + rows.length, count), rows };
}

// ── Workbooks ───────────────────────────────────────────────

const widthOf = ({ body }) => { let width = 0; for (const [, letters] of body.matchAll(/<(?:\w+:)?c\b[^>]*\br="([A-Z]+)\d+"/g)) width = Math.max(width, columnIndex(letters) + 1); return width; };
export function sheetOf(book, wanted) {
  const number = Number(wanted) || 0, sheet = book.sheets.find(({ index }) => index === number) ?? (number === 0 ? book.sheets[0] : null);
  if (!sheet) throw missing(`Die Arbeitsmappe hat kein Tabellenblatt ${number + 1}.`);
  return sheet;
}
/** `book`: the opened workbook. Returns what answers a request for { sheet, offset, limit }. */
export function openSheets(book) {
  const sheets = book.sheets.map(({ index, name, hidden }) => ({ index, name, hidden })), properties = propertiesOf(book.office), read = new Map();
  /** All rows of a sheet are found once; their cells are only read when they are shown. */
  function contentOf(sheet) {
    if (!read.has(sheet)) {
      const xml = book.office.text(sheet.part) ?? "", rows = [...rowsOf(xml)];
      read.clear(); // the sheet looked at before
      read.set(sheet, { rows, width: rows.reduce((width, row) => Math.max(width, widthOf(row)), 0), dimension: /<(?:\w+:)?dimension\b[^>]*\bref="([^"]+)"/.exec(xml)?.[1] ?? null,
        merges: Array.from(xml.matchAll(/<(?:\w+:)?mergeCell\b[^>]*\bref="([A-Z]+(\d+)(?::[A-Z]+(\d+))?)"/g), ([, range, first, last = first]) => ({ range, first: Number(first), last: Number(last) })) });
    }
    return read.get(sheet);
  }
  return (request = {}) => {
    const sheet = sheetOf(book, request.sheet), content = contentOf(sheet);
    let { width } = content, truncatedColumns = width > COLUMNS;
    const window = filled(request, content.rows.length, (offset) => content.rows.values().drop(offset).map((row) => {
      const { cells, width: own } = cellsOf(book, row, COLUMNS);
      width = Math.max(width, own);
      truncatedColumns ||= own > COLUMNS;
      for (const cell of cells) {
        if (cell.value?.length > TEXT) Object.assign(cell, { value: cut(cell.value), cut: true });
        if (cell.formula) cell.formula = cut(cell.formula);
      }
      return { row: row.number, cells };
    })), rows = window.rows.filter(({ cells }) => cells.length);
    const merges = content.merges.filter(({ first, last }) => rows.length && first <= rows.at(-1).row && last >= rows[0].row).slice(0, MERGES).map(({ range }) => range);
    return { kind: "xlsx", properties, sheets, sheet: { index: sheet.index, name: sheet.name, dimension: content.dimension, rowCount: content.rows.length, columnCount: Math.min(width, COLUMNS), ...window, rows, merges, truncatedColumns } };
  };
}

// A spreadsheet program would run a cell that begins like a formula. A negative number cannot run anything.
const RUNS = /^[=+\-@\t\r\n＝＋－＠]/, NEGATIVE = /^-\d+([.,]\d+)*( ?[%€$])?$/;
function exported({ type, value }) {
  if (type === "number") return String(value).replace(".", ",");
  const text = type === "boolean" ? (value ? "WAHR" : "FALSCH") : type === "date" ? String(value ?? "").replace("T", " ") : String(value ?? ""), safe = RUNS.test(text) && !NEGATIVE.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
/** A sheet as a German spreadsheet program opens it: semicolons, decimal comma and a byte order mark. */
export function csvOf(book, wanted) {
  const sheet = sheetOf(book, wanted);
  let csv = "\ufeff";
  for (const line of linesOf(book, sheet, exported)) {
    csv += `${line.join(";")}\r\n`;
    if (csv.length > EXPORT) throw new UserError("Das Blatt ist für den CSV-Export zu groß. Bitte das Original herunterladen.", 413);
  }
  return { csv, name: sheet.name };
}

// ── Separated values ────────────────────────────────────────

/** The records of a text from `at`, as { fields, start }. A quoted field may hold separators and line ends. */
function* recordsOf(text, separator, at = 0) {
  const plain = new RegExp(`[^\\r\\n${separator === "\t" ? "\\t" : `\\u{${separator.codePointAt(0).toString(16)}}`}]*`, "uy");
  while (at < text.length) {
    const fields = [], start = at;
    let unclosed = false;
    for (;; at++) {
      let field = "";
      if (text[at] === '"') {
        for (let open = true; open;) {
          const quote = text.indexOf('"', at + 1), end = quote < 0 ? text.length : quote;
          if (quote < 0) unclosed = true;
          field += text.slice(at + 1, end);
          at = end + 1;
          open = text[at] === '"';
          if (open) field += '"';
        }
      }
      // Also what stands behind a closing quote.
      plain.lastIndex = Math.min(at, text.length);
      field += plain.exec(text)[0];
      at = plain.lastIndex;
      fields.push(field);
      if (text[at] !== separator) break;
    }
    const ended = at < text.length;
    if (text[at] === "\r") at++;
    if (text[at] === "\n") at++;
    yield { fields, start, ended, unclosed };
  }
}
const isBlank = ({ fields }) => fields.length === 1 && !fields[0].trim();
/** The separator that splits the first lines most evenly. */
function separatorOf(text) {
  const sample = text.slice(0, 65_536);
  let best = ",", most = 0;
  for (const separator of [";", ",", "\t", "|"]) {
    const counts = recordsOf(sample, separator).filter((record) => !isBlank(record)).take(10).map(({ fields }) => fields.length - 1).toArray(), [first = 0] = counts;
    const value = first && counts.filter((count) => count === first).length * 1000 + first;
    if (value > most) [best, most] = [separator, value];
  }
  return best;
}

/** Classify the normalized line breaks with the same reader as the viewer.
 * A quoted field can contain literal line breaks as well as escaped quotes. */
export function tableBreaks(source, mime) {
  const hint = /^sep=(.)\n/i.exec(source), text = source.slice(hint?.[0].length ?? 0);
  const separator = mime === "text/tab-separated-values" ? "\t" : hint?.[1] ?? separatorOf(text);
  const roles = new Uint8Array(source.length);
  let count = hint ? 1 : 0;
  for (const { fields, ended, unclosed } of recordsOf(text, separator)) {
    if (unclosed) return null;
    for (const field of fields)
      for (let at = field.indexOf("\n"); at !== -1; at = field.indexOf("\n", at + 1)) roles[count++] = 1;
    if (ended) count++;
  }
  return { separator, roles: roles.subarray(0, count) };
}
const NUMBER = /^\s*[-+]?\s?(\d{1,3}([.\u00a0 ]\d{3})+|\d+)([.,]\d+)?\s?[%€$]?\s*$/;

/** A file of separated values in the shape of a sheet. A first line of names is its header; the values stay the text they are. */
export function openTable(bytes, mime) {
  const truncated = bytes.length > READ, limit = truncated ? bytes.lastIndexOf(10, READ) + 1 || READ : bytes.length;
  const whole = tableText(bytes, limit);
  if (whole === null) throw new UserError("Die Tabelle enthält ungültige Textdaten.", 415);
  const hint = /^sep=(.)\r?\n/i.exec(whole), text = whole.slice(hint?.[0].length ?? 0), separator = mime === "text/tab-separated-values" ? "\t" : hint?.[1] ?? separatorOf(text);
  const starts = [], lines = [];
  let header = null, line = 0, columns = 0, truncatedColumns = false;
  for (const record of recordsOf(text, separator)) {
    const { fields, start } = record;
    line++;
    if (isBlank(record)) continue;
    columns = Math.max(columns, fields.length);
    truncatedColumns ||= fields.length > COLUMNS;
    if (line === 1 && fields.length > 1 && fields.every((field) => field.trim() && !NUMBER.test(field))) header = fields.slice(0, COLUMNS).map(cut);
    else { starts.push(start); lines.push(line); }
  }
  return (request) => {
    const window = filled(request, starts.length, (offset) => recordsOf(text, separator, starts[offset]).filter((record) => !isBlank(record)).map(({ fields }, k) => ({ row: lines[offset + k],
      cells: fields.slice(0, COLUMNS).flatMap((value, col) => (value === "" ? [] : { col, type: NUMBER.test(value) ? "number" : "string", value: cut(value) })) })));
    return { kind: "table", delimiter: separator, truncated, header, sheet: { rowCount: starts.length, columnCount: Math.min(columns, COLUMNS), ...window, merges: [], truncatedColumns } };
  };
}
