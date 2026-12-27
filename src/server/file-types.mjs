// What a file really is. The bytes decide; its name and the declared type are
// only hints, and a claim the bytes contradict is refused.
import { isUtf8 } from "node:buffer";
import { text as checkedText } from "./values.mjs";
import { UserError } from "./errors.mjs";
import { isJson } from "./json.mjs";
import { zipEntries, zipRead } from "./zip.mjs";

const OOXML = "application/vnd.openxmlformats-officedocument.", ODF = "application/vnd.oasis.opendocument.";
// The first extension of a type is the one a file without a fitting name gets.
const TYPES = {
  text: {
    "text/plain": ["txt", "text", "log"], "text/markdown": ["md", "markdown"], "text/csv": ["csv"], "text/tab-separated-values": ["tsv"], "application/json": ["json"],
    "application/xml": ["xml"], "application/yaml": ["yaml", "yml"], "text/html": ["html", "htm"], "application/x-tex": ["tex"], "application/x-bibtex": ["bib"], "image/svg+xml": ["svg"],
  },
  image: { "image/png": ["png"], "image/jpeg": ["jpg", "jpeg"], "image/gif": ["gif"], "image/webp": ["webp"] },
  office: {
    [`${OOXML}wordprocessingml.document`]: ["docx"], [`${OOXML}spreadsheetml.sheet`]: ["xlsx"], [`${OOXML}presentationml.presentation`]: ["pptx"],
    [`${ODF}text`]: ["odt"], [`${ODF}spreadsheet`]: ["ods"], [`${ODF}presentation`]: ["odp"],
  },
  pdf: { "application/pdf": ["pdf"] },
};
const CATEGORY = new Map(), EXTENSIONS = new Map(), MIME = new Map();
for (const [category, types] of Object.entries(TYPES)) for (const [mime, extensions] of Object.entries(types)) {
  CATEGORY.set(mime, category);
  EXTENSIONS.set(mime, extensions);
  for (const extension of extensions) MIME.set(extension, mime);
}
export const DOCX = MIME.get("docx"), XLSX = MIME.get("xlsx"), PPTX = MIME.get("pptx"), ODS = MIME.get("ods");
const MAIN_PART = { "word/document.xml": DOCX, "xl/workbook.xml": XLSX, "ppt/presentation.xml": PPTX };

export const ACCEPTED = "Bilder (PNG, JPEG, GIF, WebP, SVG), PDF, Text und Markdown, CSV/TSV, JSON, XML, YAML, HTML, TeX/BibTeX, Word/Excel/PowerPoint (docx, xlsx, pptx) und OpenDocument (odt, ods, odp)";
/** Types a browser may show in place; everything else is a sandboxed download. */
export const INLINE_MIME = /^(application\/pdf|image\/(png|jpeg|gif|webp|svg\+xml))$/;
/** How a type is delivered: image, pdf, text, office or binary. */
export const category = (mime) => CATEGORY.get(mime) ?? "binary";
export const isMarkdown = (name, mime) => /\.(md|markdown|txt)$/i.test(name ?? "") || /^text\/(plain|markdown)$/.test(mime ?? "");

const refuse = (message) => { throw new UserError(message, 415); };
const extensionOf = (name) => /\.([A-Za-z0-9]{1,10})$/.exec(name ?? "")?.[1].toLowerCase() ?? "";
/** A file name without folders, control or reserved signs. */
export const cleanName = (name, fallback = "Datei") =>
  (checkedText(name ?? "", "Dateiname", 300).split(/[\\/]/).at(-1).replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}<>:"|?*]/gu, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "") || fallback);

/** The name with an extension that fits the type. */
export function nameForMime(name, mime) {
  const extension = extensionOf(name), known = EXTENSIONS.get(mime), clean = cleanName(name);
  const fits = known.includes(extension);
  if (fits && extensionOf(clean) === extension) return clean;
  return checkedText(`${clean.replace(/\.[A-Za-z0-9]{1,10}$/, "") || "Datei"}.${fits ? extension : known[0]}`, "Dateiname", 300);
}

export function decodeText(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch { return null; }
}
/** Tables from Windows programs are often Windows-1252; control characters still mean "not text". */
export function tableText(bytes, limit = bytes.length) {
  // An explicit mark must never be treated as Windows text when the
  // remainder is invalid. The table reader supports UTF-8 and Windows-1252.
  if ((bytes[0] === 255 && bytes[1] === 254) || (bytes[0] === 254 && bytes[1] === 255)) return null;
  // Decide on the complete input, even if a preview ends inside a character.
  const utf8 = isUtf8(bytes);
  if (!utf8 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return null;
  const text = new TextDecoder(utf8 ? "utf-8" : "windows-1252").decode(bytes.subarray(0, limit), { stream: limit < bytes.length });
  return (utf8 ? text.includes("\0") : /[\0-\x08\x0e-\x1f]/.test(text)) ? null : text;
}
export const isTable = (mime) => mime === "text/csv" || mime === "text/tab-separated-values";

function signature(bytes) {
  const { length } = bytes, ascii = (from, to) => bytes.toString("latin1", from, to);
  if (length >= 24 && ascii(0, 8) === "\x89PNG\r\n\x1a\n" && ascii(12, 16) === "IHDR") return "image/png";
  if (length >= 4 && ascii(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (length >= 13 && /^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
  if (length >= 16 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (length >= 8 && ascii(0, 5) === "%PDF-") return "application/pdf";
  return length >= 22 && ascii(0, 4) === "PK\x03\x04" ? "zip" : null;
}

// Files that can run macros, templates and slide shows would no longer open under .docx, .xlsx or .pptx.
const REFUSED_NAME = /^(xlsm|xltx|xltm|xlsb|xlam|docm|dotx|dotm|pptm|potx|potm|ppsx|ppsm|ppam)$/;
// Only the type of the main part counts, not that of an embedded object.
const REFUSED_PART = /(macroEnabled(Template)?|\.(template|slideshow))\.main\+xml/i;
function officeType(bytes, extension, stored) {
  const entries = zipEntries(bytes), declared = zipRead(bytes, entries, "mimetype", 200)?.toString("ascii").trim();
  if (declared?.startsWith(ODF) && category(declared) === "office" && entries.has("content.xml")) return declared;
  if (entries.has("[Content_Types].xml")) {
    const refused = () => REFUSED_NAME.test(extension) || [...entries.keys()].some((name) => /(^|\/)vbaProject\.bin$/i.test(name))
      || REFUSED_PART.test(zipRead(bytes, entries, "[Content_Types].xml", 1024 * 1024).toString());
    if (!stored && refused()) refuse("Office-Dateien mit Makros, Vorlagen und Bildschirmpräsentationen werden nicht angenommen. Bitte als .xlsx, .docx oder .pptx ohne Makros speichern.");
    const main = Object.keys(MAIN_PART).find((part) => entries.has(part));
    if (main) return MAIN_PART[main];
  }
  return refuse(`ZIP-Archive${extension ? ` (.${extension})` : ""} werden nur als Office- oder OpenDocument-Dateien angenommen.`);
}
function textType(bytes, extension, declared) {
  const text = extension === "csv" || extension === "tsv" ? tableText(bytes) : decodeText(bytes);
  if (text === null) refuse(`Dateityp nicht unterstützt. Erlaubt sind ${ACCEPTED}.`);
  const named = MIME.get(extension);
  const type = category(named) === "text" ? named : /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text) ? "image/svg+xml"
    : category(declared) === "text" && declared !== "image/svg+xml" ? declared : "text/plain";
  if (type === "image/svg+xml" && !/<svg[\s>]/i.test(text)) refuse("Die SVG-Datei enthält kein SVG.");
  if (type === "application/json" && !isJson(text)) refuse("Die JSON-Datei ist nicht gültig.");
  return type;
}

/** { mime, name, category }. `stored`: a file Astwerk already holds stays restorable. */
export function identify(bytes, { name, mime, stored = false } = {}) {
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes);
  if (!bytes.length) throw new UserError("Die Datei ist leer.");
  if (name != null) checkedText(name, "Dateiname", 300);
  const extension = extensionOf(name), declared = checkedText(mime ?? "", "MIME-Typ", 300).split(";")[0].trim().toLowerCase(), sign = signature(bytes);
  const type = sign === "zip" ? officeType(bytes, extension, stored) : sign ?? textType(bytes, extension, declared);
  // PNG against JPEG is only corrected; another kind of file is refused.
  if (/^(image\/(png|jpe?g|gif|webp)|application\/pdf|application\/vnd\.(openxmlformats|oasis))/.test(declared) && category(declared.replace("image/jpg", "image/jpeg")) !== category(type))
    refuse(`Die Datei ist als ${declared} angegeben, enthält aber ${type}.`);
  const named = category(MIME.get(extension));
  if (named !== "binary" && named !== "text" && named !== category(type)) refuse(`Die Datei heißt .${extension}, enthält aber ${type}.`);
  return { mime: type, name: nameForMime(name, type), category: category(type) };
}
