// Excel workbooks: their sheets, typed cells and the text of all of it. Rows
// are found by pattern and not parsed as a tree, because a sheet can be large.
import { UserError } from "./errors.mjs";
import { openOffice } from "./office.mjs";
import { decodeXml } from "./xml.mjs";

const COLUMNS = 16384, CHARACTERS = 30_000_000, NOTES = 200, NOTE = 500, GAP = 1000;
const TIMES = new Set([18, 19, 20, 21, 45, 46, 47]), DATES = new Set([14, 15, 16, 17, 22, 27, 30, 36, 50, 57]);
const BUILT_IN = { 0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 14: "mm-dd-yy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM",
  20: "h:mm", 21: "h:mm:ss", 22: "m/d/yy h:mm", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 49: "@" };

/** Whether a number format shows a "date", a "time" of day or neither. */
function calendarOf(id, code) {
  if (id === 46 || /\[(?:h+|m+|s+)\]/i.test((code ?? "").replace(/"[^"]*"|\\./g, ""))) return "duration";
  if (TIMES.has(id)) return "time";
  if (DATES.has(id)) return "date";
  const signs = (code ?? "").replace(/"[^"]*"|\\./g, "").replace(/\[(?![hms]+\])[^\]]*\]/gi, "").replace(/;.*$/, "");
  if (/^general$/i.test(signs) || !/[ymdhs]/i.test(signs)) return null;
  return /[yd]/i.test(signs) || (/m/i.test(signs) && !/[hs]/i.test(signs)) ? "date" : "time";
}
/** A day number of Excel as ISO text. */
export function excelDate(serial, from1904 = false, { time = false } = {}) {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  // Excel counts a 29 February 1900 that never was, so days before it are one off.
  const days = from1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial, iso = new Date(Math.round((days - 25_569) * 86_400_000)).toISOString();
  return time ? iso.slice(11, 19) : iso.slice(0, Number.isInteger(serial) ? 10 : 19);
}
export const columnIndex = (letters) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
export function columnName(index) {
  const letter = String.fromCharCode(65 + (index % 26));
  return index < 26 ? letter : columnName(Math.floor(index / 26) - 1) + letter;
}

const element = (name) => new RegExp(`<(?:\\w+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g");
const ROW = element("row"), CELL = element("c"), TEXT = element("t"), VALUE = element("v"), FORMULA = element("f"), STRING = element("si");
const one = (pattern, xml) => { const [found] = xml.matchAll(pattern); return found && { attributes: found[1], inner: found[2] }; };
const joined = (xml) => Array.from(xml.matchAll(TEXT), ([, , inner]) => decodeXml(inner ?? "")).join("");

export function openWorkbook(bytes) {
  const office = openOffice(bytes), book = office.xml("xl/workbook.xml", { local: true });
  if (!book) throw new UserError("Die Arbeitsmappe ist beschädigt.", 415);
  const relations = office.relations("xl/workbook.xml"), styles = office.xml("xl/styles.xml", { local: true });
  const custom = new Map((styles?.all("numFmt") ?? []).map(({ attributes }) => [Number(attributes.numFmtId), attributes.formatCode ?? ""]));
  const formats = (styles?.first("cellXfs")?.children("xf") ?? []).map(({ attributes }) => {
    const id = Number(attributes.numFmtId ?? 0), code = custom.get(id) ?? BUILT_IN[id] ?? null;
    return { code, calendar: calendarOf(id, code) };
  });
  // Rich text comes in runs; its phonetic hints are no content.
  const strings = Array.from((office.text("xl/sharedStrings.xml") ?? "").matchAll(STRING), ([, , inner = ""]) => joined(inner.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, "")));
  const sheets = (book.first("sheets")?.children("sheet") ?? []).map((sheet, index) => ({ index, name: sheet.attributes.name ?? `Tabelle ${index + 1}`,
    hidden: /hidden$/i.test(sheet.attributes.state ?? ""), part: relations.get(sheet.reference())?.target ?? null })).filter(({ part }) => part);
  return { office, sheets, strings, formats, from1904: ["1", "true", "on"].includes(book.first("workbookPr")?.attributes.date1904) };
}

/** Rows that hold cells: { number, body }. */
export function* rowsOf(xml) {
  let last = 0;
  for (const [, attributes, body] of xml.matchAll(ROW)) {
    last = Number(/\br="(\d+)"/.exec(attributes)?.[1] ?? last + 1);
    if (body && /<(?:\w+:)?c\b/.test(body)) yield { number: last, body };
  }
}

function valueOf(book, type, inner, raw, format) {
  if (type === "s") return ["string", book.strings[Number(raw)] ?? ""];
  if (type === "inlineStr") return ["string", joined(inner)];
  if (type === "str") return ["string", decodeXml(raw ?? "")];
  if (type === "b") return ["boolean", raw === "1"];
  if (type === "e") return ["error", raw === undefined ? null : decodeXml(raw)];
  if (type === "d") return ["date", raw ?? null];
  if (format?.calendar === "duration" && Number.isFinite(Number(raw))) {
    const seconds = Math.round(Math.abs(Number(raw)) * 86400);
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return ["time", (Number(raw) < 0 ? "-" : "") + parts.map(n => String(n).padStart(2, "0")).join(":")];
  }
  const date = format?.calendar && excelDate(Number(raw), book.from1904, { time: format.calendar === "time" });
  return date ? [format.calendar, date] : ["number", Number(raw)];
}
/** The typed cells of a row in its first `most` columns, and how wide the row is. */
export function cellsOf(book, { number, body }, most = COLUMNS) {
  const cells = [];
  let column = -1, width = 0;
  for (const [, attributes, inner = ""] of body.matchAll(CELL)) {
    const place = /\br="([A-Z]+)\d+"/.exec(attributes), type = /\bt="(\w+)"/.exec(attributes)?.[1] ?? "n", format = book.formats[Number(/\bs="(\d+)"/.exec(attributes)?.[1] ?? 0)];
    column = place ? columnIndex(place[1]) : column + 1;
    width = Math.max(width, column + 1);
    if (column >= most) continue;
    const stored = one(VALUE, inner), formula = one(FORMULA, inner), raw = stored ? stored.inner ?? "" : undefined;
    // Some programs write formulas without their result. An empty text is a result, an empty number is none.
    const missing = !!formula && (type === "str" ? !stored : !raw);
    if (!formula && type === "n" && !raw) continue; // styled but empty
    const [kind, value] = missing ? ["string", null] : valueOf(book, type, inner, raw, format);
    const shared = /\bsi="(\d+)"/.exec(formula?.attributes ?? "")?.[1];
    cells.push({ ref: `${columnName(column)}${number}`, col: column, type: kind, value, ...(formula?.inner !== undefined && { formula: decodeXml(formula.inner) }), ...(shared !== undefined && { shared }), ...(missing && { missing }),
      ...(format?.code && format.code !== "General" && (kind === "number" || kind === "date") && { format: format.code }) });
  }
  return { cells, width };
}

const plain = ({ type, value }) => (type === "boolean" ? (value ? "WAHR" : "FALSCH") : String(value ?? ""));
/** A cell as a reader sees it: a missing result is named, percent and currency keep their unit. */
function shown(cell) {
  if (cell.missing) return "(ohne gespeichertes Ergebnis)";
  if (cell.type !== "number" || !cell.format) return plain(cell);
  const format = cell.format.split(";")[0].replace(/[_*]./g, "");
  if (format.replace(/"[^"]*"|\\./g, "").includes("%")) return `${Number((cell.value * 100).toPrecision(12))} %`;
  const currency = /\[\$([^\-\]]+)/.exec(format)?.[1] ?? /[€$£¥]|CHF/.exec(format.replace(/\[[^\]]*\]/g, ""))?.[0];
  return currency ? `${cell.value} ${currency}` : String(cell.value);
}
/** The rows of a sheet as lists of texts; empty cells and rows keep their place. */
export function* linesOf(book, { part }, format) {
  let last = 0;
  for (const row of rowsOf(book.office.text(part) ?? "")) {
    const { cells, width } = cellsOf(book, row), line = [];
    if (width > COLUMNS) throw new UserError("Das Tabellenblatt hat zu viele Spalten.", 413);
    if (!cells.length) continue;
    for (let gap = Math.min(row.number - last - 1, GAP); gap > 0; gap--) yield [];
    last = row.number;
    for (const cell of cells) line[cell.col] = format(cell);
    yield Array.from(line, (value) => value ?? "");
  }
}

const note = (value) => { const line = value.replace(/\s+/g, " ").trim(); return line.length > NOTE ? `${line.slice(0, NOTE)} …` : line; };
function commentsOf({ office }, part) {
  const target = [...office.relations(part).values()].find(({ type, external }) => type === "comments" && !external)?.target;
  // Threaded comments carry a notice for old programs before their words.
  return (target && office.xml(target, { local: true })?.all("comment") || []).map((comment) =>
    `${comment.attributes.ref}: ${note(comment.all("t").map(({ text }) => text).join("").replace(/^\[Threaded comment\][\s\S]*?Comment:/, ""))}`);
}
const listed = (title, lines) => (lines.length ? `\n${title}:\n${lines.slice(0, NOTES).join("\n")}${lines.length > NOTES ? `\n(… ${lines.length - NOTES} weitere in der Originaldatei)` : ""}` : "");

/** Every sheet under its name, tab-separated, followed by its formulas and comments. */
export function workbookText(bytes) {
  const book = openWorkbook(bytes);
  let text = "";
  for (const sheet of book.sheets) {
    const formulas = [], sharedBy = new Map();
    text += `${text ? "\n\n" : ""}## ${sheet.name}${sheet.hidden ? " (ausgeblendet)" : ""}`;
    const read = (cell) => {
      if (cell.formula) {
        formulas.push(`${cell.ref}: =${note(cell.formula)}`);
        if (cell.shared !== undefined) sharedBy.set(cell.shared, cell.ref);
      } else if (sharedBy.has(cell.shared)) formulas.push(`${cell.ref}: wie ${sharedBy.get(cell.shared)}`);
      return shown(cell);
    };
    for (const line of linesOf(book, sheet, read)) {
      if (line.length) text += `\n${line.join("\t")}`;
      if (text.length > CHARACTERS) return `${text.slice(0, CHARACTERS)}\n(… gekürzt)`;
    }
    text += listed("Formeln", formulas) + listed("Kommentare", commentsOf(book, sheet.part));
  }
  return text;
}
