// The readable text of a stored file, for language models.
import { UserError } from "./errors.mjs";
import { DOCX, PPTX, XLSX, category, decodeText, isTable, tableText } from "./file-types.mjs";
import { alpha, MiB } from "./limits.mjs";
import { openOffice } from "./office.mjs";
import { workbookText } from "./sheets.mjs";
import { wordText } from "./word-content.mjs";
import { slideParts } from "./slides.mjs";

const PAGES = 500;
const OMIT = new Set(["w:del", "w:moveFrom", "w:instrText", "w:delText", "mc:Fallback", "text:tracked-changes", "dc:creator", "dc:date"]);
const INLINE = new Set(["w:t", "a:t", "m:t", "text:p", "text:h", "text:span", "text:a"]);
const BREAK = new Set(["w:p", "a:p", "text:p", "text:h"]);
const SIGNS = new Map([["w:tab", "\t"], ["text:tab", "\t"], ["a:tab", "\t"], ["w:br", "\n"], ["a:br", "\n"], ["text:line-break", "\n"]]);

/** Extract visible text once. Repetition in ODS is multiplicative, so charge
 * each expansion before allocating it, including repeated rows of cells. */
function wordsOf(root) {
  let remaining = 30_000_000;
  function repeat(value, count) {
    const times = Number(count ?? 1);
    if (!Number.isSafeInteger(times) || times < 1 || times > 1_048_576 || (remaining -= times * value.length) < 0)
      throw new UserError("Die Tabelle ist zu groß zum Lesen.", 413);
    return value.repeat(times);
  }
  function read(node) {
    const { name } = node;
    if (OMIT.has(name)) return "";
    if (SIGNS.has(name)) return SIGNS.get(name);
    if (name === "text:s") return repeat(" ", node.get("c"));
    const text = node.content.map(child => {
      if (typeof child !== "string") return read(child);
      return INLINE.has(name) || child.trim() ? child : "";
    }).join("");
    if (BREAK.has(name)) return text + "\n";
    if (name === "office:annotation") return "[Kommentar: " + text.trim() + "] ";
    if (name === "table:table-cell" || name === "table:covered-table-cell")
      return repeat(text.replace(/\n$/, "") + "\t", node.get("number-columns-repeated"));
    if (name === "table:table-row") return repeat(text.trimEnd() + "\n", node.get("number-rows-repeated"));
    if (name === "table:table") return "\n\n## " + (node.get("name") ?? "") + (hidden.has(node.get("style-name")) ? " (ausgeblendet)" : "") + "\n" + text;
    return text;
  }
  if (!root) return "";
  const hidden = new Set(root.all("style:style").filter(style => style.first("style:table-properties")?.get("display") === "false").map(style => style.get("name")));
  return read(root.first("office:body") ?? root).trim();
}

function slidesText(office) {
  const { parts, truncated } = slideParts(office);
  let remaining = 30_000_000;
  const slides = parts.map((part, index) => {
    const slide = office.xml(part), hidden = ["0", "false"].includes(slide.elements[0]?.get("show"));
    const notes = [...office.relations(part).values()].find(rel => rel.type === "notesSlide" && !rel.external);
    const spoken = notes && office.xml(notes.target)?.all("p:sp").filter(shape => shape.first("p:ph")?.get("type") === "body").map(wordsOf).join("\n");
    const text = wordsOf(slide);
    if ((remaining -= text.length + (spoken?.length ?? 0)) < 0) throw new UserError("Das Dokument ist zu umfangreich für die Vorschau.", 413);
    return `## Folie ${index + 1}${hidden ? " (ausgeblendet)" : ""}\n${text}${spoken ? "\nNotizen: " + spoken : ""}`;
  });
  if (truncated) slides.push("(… gekürzt)");
  return slides.join("\n\n");
}
function officeText(bytes, mime) {
  if (mime === XLSX) return workbookText(bytes);
  const office = openOffice(bytes);
  if (mime === DOCX) return wordText(office);
  return mime === PPTX ? slidesText(office) : wordsOf(office.xml("content.xml"));
}

/** Opens a PDF without running or loading anything it names. The caller closes it. */
export async function openPdf(bytes, options = {}) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0, enableXfa: false,
    ...(alpha() && { maxImageSize: 12_000_000, canvasMaxAreaInBytes: 32 * MiB }), ...options });
  try {
    const document = await task.promise;
    if (alpha() && document.numPages > 150) throw new UserError("Die Alpha unterstützt Vorschauen bis 150 PDF-Seiten.", 413);
    return { document, close: () => task.destroy() };
  } catch (error) { await task.destroy(); throw error; }
}
async function pdfText(bytes) {
  let open;
  try {
    open = await openPdf(bytes);
    const { document } = open, { numPages: pages } = document, parts = [];
    for (let number = 1; number <= Math.min(pages, PAGES); number++) {
      const page = await document.getPage(number), { items } = await page.getTextContent();
      parts.push(`## Seite ${number}\n${items.map(({ str = "", hasEOL }) => str + (hasEOL ? "\n" : "")).join("").replace(/[ \t]+\n/g, "\n").trim()}`);
      page.cleanup();
    }
    if (pages > PAGES) parts.push(`(… ${pages - PAGES} weitere Seiten nicht gelesen)`);
    return { text: parts.join("\n\n"), pages };
  } catch (error) {
    if (error instanceof UserError) throw error;
    return { text: "", error: "Der PDF-Text konnte nicht gelesen werden (beschädigt oder verschlüsselt)." };
  } finally { await open?.close(); }
}

/** { text, pages?, error? }, or null for a type without text. A scanned PDF has an empty text. */
export async function textOf(bytes, mime) {
  const kind = category(mime);
  if (kind === "text") return { text: (isTable(mime) ? tableText(bytes) : decodeText(bytes)) ?? "" };
  if (kind === "office") return { text: officeText(bytes, mime) };
  return kind === "pdf" ? pdfText(bytes) : null;
}
