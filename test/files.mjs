// Files built for tests: Office packages from exactly the XML a test needs, PDFs, pictures.
import { crc32, deflateSync } from "node:zlib";
import { zipWrite } from "../src/server/zip.mjs";

const OOXML = "application/vnd.openxmlformats-officedocument.", NAMESPACES = 'xmlns:w="w" xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:wp="wp"';
export const MIME = { docx: `${OOXML}wordprocessingml.document`, xlsx: `${OOXML}spreadsheetml.sheet`, pptx: `${OOXML}presentationml.presentation`, odt: "application/vnd.oasis.opendocument.text", pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", webp: "image/webp", csv: "text/csv", tsv: "text/tab-separated-values", xml: "application/xml" };

/** [id, type, target, external] of each reference a part makes. */
export const relations = (...list) => `<Relationships>${list.map(([id, type, target, external]) => `<Relationship Id="${id}" Type="http://schemas.example/${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
const office = (parts) => zipWrite(Object.entries({ "[Content_Types].xml": "<Types/>", ...parts }));

export const word = (body, parts) => office({ "word/document.xml": `<w:document ${NAMESPACES}><w:body>${body}</w:body></w:document>`, ...parts });
export const paragraph = (text, before = "") => `<w:p>${before}<w:r><w:t>${text}</w:t></w:r></w:p>`;

/** `slides`: the shapes of each slide, or [shapes, attributes of the slide]. They are stored in the opposite order, as after moving them. */
export function presentation(slides, parts) {
  const file = (n) => `slides/slide${slides.length - n}.xml`;
  return office({
    "ppt/presentation.xml": `<p:presentation ${NAMESPACES}><p:sldIdLst>${slides.map((_, n) => `<p:sldId r:id="s${n}"/>`).join("")}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": relations(...slides.map((_, n) => [`s${n}`, "slide", file(n)])),
    ...Object.fromEntries(slides.map((slide, n) => { const [shapes, attributes = ""] = [slide].flat(); return [`ppt/${file(n)}`, `<p:sld ${NAMESPACES} ${attributes}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`]; })), ...parts,
  });
}
export const placed = (x, y, width, height) => `<a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></a:xfrm>`;
export const textBox = (text, place = "", { kind = "", run = "", paragraph: properties = "" } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="x"/><p:nvPr>${kind && `<p:ph type="${kind}"/>`}</p:nvPr></p:nvSpPr><p:spPr>${place}</p:spPr><p:txBody><a:p>${properties}<a:r>${run}<a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

const letter = (n) => String.fromCharCode(65 + n);
/** `sheets`: name → rows of texts and numbers, or the XML of the sheet. */
export function workbook(sheets, parts, properties = "") {
  const names = Object.keys(sheets), cell = (value, at) => (typeof value === "number" ? `<c r="${at}"><v>${value}</v></c>` : `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`);
  const rows = (list) => `<sheetData>${list.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => cell(value, `${letter(c)}${r + 1}`)).join("")}</row>`).join("")}</sheetData>`;
  return office({
    "xl/workbook.xml": `<workbook xmlns:r="r">${properties}<sheets>${names.map((name, n) => `<sheet name="${name}" sheetId="${n + 1}" r:id="t${n}"${name.startsWith("(") ? ' state="hidden"' : ""}/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relations(...names.map((_, n) => [`t${n}`, "worksheet", `worksheets/sheet${n + 1}.xml`])),
    ...Object.fromEntries(names.map((name, n) => [`xl/worksheets/sheet${n + 1}.xml`, `<worksheet>${typeof sheets[name] === "string" ? sheets[name] : rows(sheets[name])}</worksheet>`])), ...parts,
  });
}

/** A PDF from the bodies of its objects. The first one is the catalogue. */
export function pdfOf(objects) {
  const parts = [Buffer.from("%PDF-1.7\n")], places = [];
  let at = parts[0].length;
  for (const [n, body] of objects.entries()) {
    const bytes = Buffer.concat([Buffer.from(`${n + 1} 0 obj\n`), Buffer.from(body, "latin1"), Buffer.from("\nendobj\n")]);
    places.push(at);
    parts.push(bytes);
    at += bytes.length;
  }
  const table = places.map((place) => `${String(place).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.concat([...parts, Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info << /Title (Bericht) /Author (Eva) /CreationDate (D:20240506070809Z) >> >>\nstartxref\n${at}\n%%EOF\n`)]);
}
/** A packed stream as the body of an object. `dictionary`: what else it says. */
export function stream(dictionary, content) {
  const packed = deflateSync(content);
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`), packed, Buffer.from("\nendstream")]);
}
/** One page with this content, and more objects from the fifth on. */
export const onePage = (content, { box = "[0 0 595 842]", resources = "", objects = [] } = {}) =>
  pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", `<< /Type /Page /Parent 2 0 R /MediaBox ${box} /Resources << ${resources} >> /Contents 4 0 R >>`, stream("", content), ...objects]);

/** A PDF in A4 with a list of lines on each page, the first line 142 points below the top, and a bookmark to every page. */
export function pdf(pages, { size = 24 } = {}) {
  const count = pages.length, page = (n) => 5 + n * 2, bookmark = (n) => 5 + count * 2 + n, safe = (text) => text.replace(/[\\()]/g, "\\$&");
  return pdfOf([
    "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>", `<< /Type /Pages /Count ${count} /Kids [${pages.map((_, n) => `${page(n)} 0 R`).join(" ")}] >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /First ${bookmark(0)} 0 R /Last ${bookmark(count - 1)} 0 R /Count ${count} >>`,
    ...pages.flatMap((lines, n) => [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F 3 0 R >> >> /Contents ${page(n) + 1} 0 R >>`,
      stream("", Buffer.from(`BT /F ${size} Tf ${size * 1.4} TL 72 700 Td ${[lines].flat().map((line) => `(${safe(line)}) Tj T*`).join(" ")} ET`, "latin1"))]),
    ...pages.map((_, n) => `<< /Title (Kapitel ${n + 1}) /Parent 4 0 R /Dest [${page(n)} 0 R /Fit]${n ? ` /Prev ${bookmark(n - 1)} 0 R` : ""}${n < count - 1 ? ` /Next ${bookmark(n + 1)} 0 R` : ""} >>`),
  ]);
}

/** A PNG in one colour. `data` replaces its contents. */
export function png(width, height, [red, green, blue] = [40, 160, 100], data) {
  const chunk = (type, body) => { const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(type), body, Buffer.alloc(4)]); bytes.writeUInt32BE(body.length); bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4); return bytes; };
  const head = Buffer.alloc(13), row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([red, green, blue]))]);
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", data ?? deflateSync(Buffer.concat(Array(height).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
