// Files as people read them: every format, long ones, broken ones and hostile ones.
import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { MIME, onePage, paragraph, pdf, pdfOf, placed, png, presentation, relations, stream, textBox, word, workbook } from "./files.mjs";
import { cacheFile, prune, readCached, writeCached } from "../src/server/cache.mjs";
import { limiter, once } from "../src/server/limiter.mjs";
import { sizeOf } from "../src/server/pictures.mjs";
import { readFile } from "../src/server/reader.mjs";
import { findQuote, passageBody, passagesOf, positioned, locate } from "../src/shared/quote.js";
import { startInstance } from "../tools/instance.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
let app, project;
before(async () => { app = await startInstance(ROOT); project = (await app.call("POST", "/api/projects", { name: "Dateien" })).body.id; });
after(() => app.stop());

/** Stores a file; returns its address in the API. */
async function store(name, bytes, { base = app.base, owner = project } = {}) {
  const response = await fetch(`${base}/api/projects/${owner}/files?name=${encodeURIComponent(name)}`, { method: "POST", headers: { "Content-Type": MIME[name.split(".").at(-1)] }, body: bytes }), answer = await response.json();
  assert.equal(response.status, 200, JSON.stringify(answer));
  return `/api/items/${answer[0].id}`;
}
const ok = async (url) => { const { status, body } = await app.call("GET", url); assert.equal(status, 200, `${url}: ${JSON.stringify(body)}`); return body; };
const refused = async (status, url, message = /./) => { const answer = await app.call("GET", url); assert.equal(answer.status, status, `${url}: ${JSON.stringify(answer.body)}`); assert.match(answer.body.error, message); };
const document = async (name, bytes, query = "") => ok(`${await store(name, bytes)}/document${query}`);
const picture = async (url, headers = {}) => { const response = await fetch(app.base + url, { headers }); return { status: response.status, headers: response.headers, bytes: Buffer.from(await response.arrayBuffer()) }; };
const text = ({ runs }) => runs.map((run) => run.text ?? "").join("");

// ── Word ────────────────────────────────────────────────────

test("a Word document arrives as headings, formatted text, links, lists, tables and pictures", async () => {
  const mark = (properties, words) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${words}</w:t></w:r>`, numbered = (level, list) => `<w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${list}"/></w:numPr></w:pPr>`;
  const model = await document("bericht.docx", word(`${paragraph("Titel", '<w:pPr><w:pStyle w:val="U1"/><w:jc w:val="both"/></w:pPr>')}
    <w:p>${mark("<w:b/>", "fe")}${mark("<w:b w:val=\"true\"/>", "tt")}${mark("<w:b w:val=\"0\"/><w:i/>", " kursiv")}${mark('<w:vertAlign w:val="superscript"/>', "2")}${mark('<w:position w:val="-4"/>', "3")}<w:hyperlink r:id="web"><w:r><w:t>Netz</w:t></w:r></w:hyperlink></w:p>
    ${paragraph("Punkt", numbered(0, 1))}${paragraph("Schritt", numbered(1, 1))}
    <w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>${paragraph("Oben")}</w:tc></w:tr><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc>${paragraph("Rechts")}</w:tc></w:tr></w:tbl>
    <w:p><w:r><w:drawing><wp:extent cx="1270000" cy="635000"/><wp:docPr descr="Ein Foto"/><a:blip r:embed="bild"/></w:drawing><w:br w:type="page"/></w:r></w:p>`, {
    "word/_rels/document.xml.rels": relations(["web", "hyperlink", "https://example.org/?a=1&amp;b=2", true], ["bild", "image", "media/foto.png"]), "word/media/foto.png": png(400, 200),
    "word/styles.xml": '<w:styles><w:style w:styleId="U1"><w:name w:val="heading 1"/></w:style></w:styles>', "docProps/core.xml": "<cp:coreProperties><dc:title>Mein Bericht</dc:title><dc:creator>Eva</dc:creator></cp:coreProperties>",
    "word/numbering.xml": '<w:numbering><w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num></w:numbering>',
  }));
  const [title, line, point, step, table, photo, end] = model.blocks;
  assert.deepEqual([model.kind, model.fileName, model.properties, model.images], ["docx", "bericht.docx", { title: "Mein Bericht", creator: "Eva" }, ["word/media/foto.png"]]);
  assert.deepEqual([title.type, title.level, title.align, text(title)], ["heading", 1, "justify", "Titel"]);
  // Two runs that look the same are one, whatever way their formatting is written.
  assert.deepEqual(line.runs, [{ text: "fett", bold: true }, { text: " kursiv", italic: true }, { text: "2", superscript: true }, { text: "3", subscript: true }, { text: "Netz", href: "https://example.org/?a=1&b=2" }]);
  assert.deepEqual([point.list.ordered, point.list.level, step.list.ordered, step.list.level], [false, 0, true, 1]);
  assert.deepEqual([table.rows[0][0].colSpan, table.rows[0][0].rowSpan, table.rows[1].length, text(table.rows[1][0].blocks[0])], [2, 2, 1, "Rechts"]);
  assert.deepEqual([photo.runs[0], end], [{ image: "word/media/foto.png", alt: "Ein Foto", width: 100, height: 50 }, { type: "pageBreak" }]);
});

test("what a Word file has deleted, points outside or defines itself is not shown and not followed", async () => {
  const link = (id) => `<w:hyperlink r:id="${id}"><w:r><w:t>${id}</w:t></w:r></w:hyperlink>`, blip = (id) => `<w:r><w:drawing><a:blip r:embed="${id}" r:link="${id}"/></w:drawing></w:r>`;
  const body = word(`<w:p><w:r><w:t>Bleibt</w:t></w:r><w:del><w:r><w:t>weg</w:t></w:r></w:del><w:ins><w:r><w:t> neu</w:t></w:r></w:ins></w:p><w:p>${link("skript")}${link("datei")}</w:p><w:p>${["fern", "hoch", "teil"].map(blip).join("")}</w:p>`,
    { "word/_rels/document.xml.rels": relations(["skript", "hyperlink", "javascript:alert(1)", true], ["datei", "hyperlink", "file:///etc/passwd", true], ["fern", "image", "http://127.0.0.1/x.png", true], ["hoch", "image", "../../../etc/passwd"], ["teil", "image", "document.xml"]) });
  const model = await document("fremd.docx", body);
  assert.deepEqual(model.blocks.map(({ runs }) => runs), [[{ text: "Bleibt neu" }], [{ text: "skriptdatei" }], []]);
  assert.deepEqual(model.images, []);
  const entities = Buffer.from(body); // the same length, so that only the text differs
  assert.equal((await ok(`${await store("noch.docx", entities)}/text`)).text, "Bleibt neu\nskriptdatei");
});

// ── Presentations ───────────────────────────────────────────

test("a presentation keeps the order of its slides, inherited places, groups, tables, notes and hidden slides", async () => {
  const layout = `<p:sldLayout><p:cSld><p:spTree>${textBox("", placed(10, 20, 100, 30), { kind: "title" })}</p:spTree></p:cSld></p:sldLayout>`, uses = relations(["l", "slideLayout", "../slideLayouts/a.xml"], ["n", "notesSlide", "../notesSlides/n.xml"], ["b", "image", "../media/b.png"]);
  const group = `<p:grpSp><p:grpSpPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="1270000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="2540000"/></a:xfrm></p:grpSpPr>${textBox("innen", placed(100, 0, 100, 100), { run: '<a:rPr b="1" sz="2400"/>', paragraph: '<a:pPr lvl="1"><a:buChar char="x"/></a:pPr>' })}</p:grpSp>`;
  const table = `<p:graphicFrame><p:nvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="12700" cy="12700"/></p:xfrm><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Zelle</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame>`;
  const model = await document("folien.pptx", presentation([textBox("Zuerst", "", { kind: "title" }), [`${textBox("Danach", "", { kind: "ctrTitle" })}${group}${table}<p:pic><p:nvPicPr><p:cNvPr id="2" descr="Bild"/><p:nvPr/></p:nvPicPr><a:blip r:embed="b"/></p:pic>`, 'show="0"']], {
    "ppt/slides/_rels/slide1.xml.rels": uses, "ppt/slides/_rels/slide2.xml.rels": uses, "ppt/slideLayouts/a.xml": layout, "ppt/media/b.png": png(8, 8), "docProps/thumbnail.png": png(8, 8),
    "ppt/notesSlides/n.xml": `<p:notes><p:cSld><p:spTree>${textBox("3", "", { kind: "sldNum" })}${textBox("Langsam sprechen", "", { kind: "body" })}</p:spTree></p:cSld></p:notes>`,
  }));
  const [first, second] = model.slides, inner = second.shapes.find(({ paragraphs }) => paragraphs && text(paragraphs[0]) === "innen");
  assert.deepEqual([model.width, model.height, model.slideCount, model.thumbnail], [720, 405, 2, "docProps/thumbnail.png"]);
  assert.deepEqual(model.slides.map(({ number, title, hidden, notes }) => [number, title, hidden, notes]), [[1, "Zuerst", false, "Langsam sprechen"], [2, "Danach", true, "Langsam sprechen"]]);
  assert.deepEqual(first.shapes[0], { type: "text", placeholder: "title", x: 10, y: 20, width: 100, height: 30, paragraphs: [{ runs: [{ text: "Zuerst" }] }] });
  assert.deepEqual([inner.x, inner.y, inner.width, inner.height, inner.paragraphs[0]], [150, 100, 50, 50, { runs: [{ text: "innen", bold: true, size: 24 }], level: 1, bullet: "char" }]);
  assert.deepEqual(second.shapes.slice(2).map(({ rows, image, alt }) => rows ?? [image, alt]), [[["Zelle"]], ["ppt/media/b.png", "Bild"]]);
});

test("a title that is a table does not keep the other slides from being shown", async () => {
  const table = '<p:graphicFrame><p:nvGraphicFramePr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvGraphicFramePr><a:tbl><a:tr><a:tc/></a:tr></a:tbl></p:graphicFrame>';
  assert.deepEqual((await document("titel.pptx", presentation([table, textBox("Zwei", "", { kind: "title" })]))).slides.map(({ title }) => title), [null, "Zwei"]);
});

// ── Tables ──────────────────────────────────────────────────

test("a workbook gives typed cells, dates, formulas and merged cells, and a sheet as a safe CSV file", async () => {
  const sheet = '<dimension ref="A1:G3"/><sheetData><row r="1"><c r="A1" t="b"><v>1</v></c><c r="B1" t="e"><v>#DIV/0!</v></c><c r="C1" t="s"><v>0</v></c><c r="D1" s="1"><v>0</v></c><c r="E1" s="2"><v>-1234.5</v></c><c r="F1"><f>SUM(E1)</f></c></row><row r="3"><c r="B3" t="inlineStr"><is><t>=1+1;"x"</t></is></c></row></sheetData><mergeCells><mergeCell ref="A3:B3"/></mergeCells>';
  const at = await store("mappe.xlsx", workbook({ Daten: sheet, "(Versteckt)": [["x"]] }, { "xl/sharedStrings.xml": "<sst><si><r><t>Ge</t></r><r><t>teilt</t></r></si></sst>",
    "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="4"/></cellXfs></styleSheet>' }, '<workbookPr date1904="1"/>'));
  const { sheets, sheet: shown } = await ok(`${at}/document`);
  assert.deepEqual(sheets.map(({ name, hidden }) => [name, hidden]), [["Daten", false], ["(Versteckt)", true]]);
  assert.deepEqual(shown.rows[0].cells.map(({ type, value }) => [type, value]), [["boolean", true], ["error", "#DIV/0!"], ["string", "Geteilt"], ["date", "1904-01-01"], ["number", -1234.5], ["string", null]]);
  assert.deepEqual([shown.rows[0].cells[4].format, shown.rows[0].cells[5].formula, shown.rows[0].cells[5].missing], ["#,##0.00", "SUM(E1)", true]);
  assert.deepEqual([shown.rows[1].row, shown.merges, shown.columnCount, shown.dimension], [3, ["A3:B3"], 6, "A1:G3"]);
  const saved = await picture(`${at}/sheet.csv`);
  assert.equal(decodeURIComponent(saved.headers.get("content-disposition")), "attachment; filename*=UTF-8''mappe – Daten.csv");
  assert.equal(saved.bytes.toString(), "\ufeffWAHR;#DIV/0!;Geteilt;1904-01-01;-1234,5;\r\n\r\n;\"'=1+1;\"\"x\"\"\"\r\n");
  assert.equal((await ok(`${at}/document?sheet=1`)).sheet.name, "(Versteckt)");
  for (const url of ["/document?sheet=7", "/sheet.csv?sheet=7"]) await refused(404, at + url, /kein Tabellenblatt 8/);
});

test("a file of separated values finds its separator, header and quotes, also from older Windows programs", async () => {
  const german = await document("orte.csv", "\ufeffOrt;Wert;Hinweis\r\nKiel;1.234,5;\"mit ; und\nUmbruch \"\"x\"\"\"\r\n\r\nUlm;;ende\r\n");
  assert.deepEqual([german.delimiter, german.header, german.sheet.rowCount], [";", ["Ort", "Wert", "Hinweis"], 2]);
  assert.deepEqual(german.sheet.rows[0].cells.map(({ type, value }) => [type, value]), [["string", "Kiel"], ["number", "1.234,5"], ["string", 'mit ; und\nUmbruch "x"']]);
  assert.deepEqual(german.sheet.rows[1].cells.map(({ col }) => col), [0, 2]);
  assert.deepEqual((await document("alt.csv", Buffer.from("Ort;Preis\nK\xf6ln \x96 S\xfcd;5 \x80\n", "latin1"))).sheet.rows[0].cells.map(({ value }) => value), ["Köln – Süd", "5 €"]);
  const plain = await document("zahlen.csv", "1,2\n3,4\n"), hinted = await document("hinweis.csv", "sep=|\na|b\n1|2\n"), tabs = await document("tab.tsv", "a\tb;c\n1\t2\n");
  assert.deepEqual([plain.header, plain.delimiter, hinted.delimiter, tabs.delimiter, tabs.header], [null, ",", "|", "\t", ["a", "b;c"]]);
  assert.equal((await document("lang.csv", `a;b\n${"x".repeat(5000)};1\n`)).sheet.rows[0].cells[0].value.length, 2002);
});

test("long files arrive one window at a time", async () => {
  const files = { "lang.docx": word(Array.from({ length: 1001 }, (_, n) => paragraph(n)).join("")), "lang.pptx": presentation(Array.from({ length: 70 }, (_, n) => textBox(n))), "lang.xlsx": workbook({ A: Array.from({ length: 450 }, (_, n) => [n]) }), "lang.csv": `n;m\n${Array.from({ length: 450 }, (_, n) => `${n};1`).join("\n")}` };
  const windows = { "lang.docx": [400, 1001, 1000], "lang.pptx": [24, 70, 60], "lang.xlsx": [200, 450, 2000], "lang.csv": [200, 450, 2000] };
  await Promise.all(Object.entries(files).map(async ([name, bytes]) => {
    const at = await store(name, bytes), [usual, count, most] = windows[name], shown = async (query) => { const model = await ok(`${at}/document${query}`), part = model.sheet ?? model; return [(part.rows ?? part.blocks ?? part.slides).length, part.rowCount ?? part.blockCount ?? part.slideCount, part.limit, part.nextOffset]; };
    assert.deepEqual(await shown(""), [usual, count, usual, usual], name);
    assert.deepEqual(await shown(`?offset=${count - 5}&limit=99999`), [5, count, most, null], name);
    assert.deepEqual((await shown("?offset=-3&limit=x")).slice(0, 2), [usual, count], name);
    assert.deepEqual((await shown("?offset=99999"))[0], 0, name);
  }));
});

// ── PDF ─────────────────────────────────────────────────────

test("a PDF tells its pages and chapters, is searched and marked across line ends, and has text to select", async () => {
  const at = await store("bericht.pdf", pdf([["Die Wurzel und die Wur-", "zel tragen."], "Nichts", "wurzel (Klammer)"])), model = await ok(`${at}/document`);
  assert.deepEqual([model.kind, model.pageCount, model.pages[1], model.truncated], ["pdf", 3, { number: 2, width: 595, height: 842 }, false]);
  assert.deepEqual([model.properties.title, model.properties.creator, model.properties.created], ["Bericht", "Eva", "2024-05-06T07:08:09"]);
  assert.deepEqual(model.outline.map(({ title, page }) => [title, page]), [["Kapitel 1", 1], ["Kapitel 2", 2], ["Kapitel 3", 3]]);
  const found = await ok(`${at}/search?q=WURZEL`);
  assert.deepEqual([found.query, found.matches, found.pages, found.searchedPages, found.hasText, found.hits.map(({ page, count, match }) => [page, count, match])], ["WURZEL", 3, 2, 3, true, [[1, 2, "Wurzel"], [3, 1, "wurzel"]]]);
  assert.deepEqual([(await ok(`${at}/search?q=%20`)).hits, (await ok(`${at}/search`)).query], [[], ""]);
  const { pages: [first, , third] } = await ok(`${at}/marks?q=wurzel&pages=1,2,x,3,3,0,99`), [x, y, width, height] = first.rects[0];
  assert.deepEqual([first.rects.length, third.page, third.rects.length], [3, 3, 1], "the broken word is marked on both lines");
  assert.ok(x > 0.18 && x < 0.24 && y < 142 / 842 && y + height > 142 / 842 && width > 0.1 && width < 0.16, `${x} ${y} ${width} ${height}`);
  const layer = await ok(`${at}/layer?page=3`);
  assert.deepEqual([layer.runs.map((run) => run.text).join(""), Math.round(layer.runs[0].box[0] * 595), layer.truncated], ["wurzel (Klammer)", 72, false]);
  await refused(400, `${at}/marks?q=x`, /Seitenzahlen/);
  for (const [status, url] of [[400, "/layer"], [404, "/layer?page=4"], [400, "/preview?page=0"], [404, "/preview?page=4"]]) await refused(status, at + url, /Seite/);
});

test("a quote is found in the text of a page as people read it, and its note survives as Markdown", () => {
  const original = "Die Wur- \nzel und die \ufb01nale  Wu\u00adrzel:\nZu\u0308ge", { text: plain, from, to } = positioned(original), piece = (word) => { const at = plain.indexOf(word); return original.slice(from[at], to[at + word.length - 1]); };
  assert.equal(plain, "Die Wurzel und die finale Wurzel: Züge");
  assert.deepEqual(["Wurzel", "fin", "Züge"].map(piece), ["Wur- \nzel", "\ufb01n", "Zu\u0308ge"]);
  assert.deepEqual([original.slice(...findQuote(original, "FINALE wurzel")), findQuote(original, "fehlt"), findQuote(original, " ")], ["\ufb01nale  Wu\u00adrzel", null, null]);
  const sha = "a".repeat(64), quote = "1. Der *Stern* [2] kostet `x_y` <viel>", one = passageBody({ quote, comment: "Wichtig.", label: "Bericht_[neu].pdf", sha, page: 12 }), two = passageBody({ comment: "nur die Seite", label: "a.pdf", sha, page: 3 });
  assert.deepEqual(passagesOf(`${one}\n\nDazwischen.\n\n${two}`), [{ sha, page: 12, quote, comment: "Wichtig." }, { sha, page: 3, quote: "", comment: "Dazwischen.\n\nnur die Seite" }]);
});

// ── Pictures ────────────────────────────────────────────────

/** A photo in four colours as a camera writes it that was held like this, with another block of the same kind behind, as programs for editing pictures add it. */
async function photo(orientation) {
  const { createCanvas } = await import("@napi-rs/canvas"), canvas = createCanvas(320, 200), context = canvas.getContext("2d");
  for (const [colour, x, y] of [["#f00", 0, 0], ["#0f0", 160, 0], ["#00f", 0, 100]]) { context.fillStyle = colour; context.fillRect(x, y, 160, 100); }
  const bytes = canvas.toBuffer("image/jpeg"), block = (content) => { const head = Buffer.from([0xff, 0xe1, 0, 0]); head.writeUInt16BE(content.length + 2, 2); return Buffer.concat([head, content]); };
  return Buffer.concat([bytes.subarray(0, 2), block(Buffer.from(`4578696600004d4d002a0000000800010112000300000001000${orientation}000000000000`, "hex")), block(Buffer.from("http://ns.adobe.com/xap/1.0/\0<x/>")), bytes.subarray(2)]);
}
test("a photo tells its size and stands upright in its preview, however the camera was held", async () => {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas"), signs = ["schwarz", "blau", "grün", "", "rot"];
  // The colours from the upper left to the lower right, as people see the photo.
  for (const [orientation, seen] of [[1, "rot grün blau schwarz"], [3, "schwarz blau grün rot"], [6, "blau rot schwarz grün"], [8, "grün schwarz rot blau"]]) {
    const at = await store(`foto${orientation}.jpg`, await photo(orientation)), model = await ok(`${at}/document`), turned = orientation > 4;
    assert.deepEqual([model.kind, model.width, model.height, model.orientation, model.displayWidth, model.displayHeight], ["image", 320, 200, orientation, ...(turned ? [200, 320] : [320, 200])]);
    const { headers, bytes } = await picture(`${at}/preview?width=160`), { width, height } = sizeOf(bytes), context = createCanvas(width, height).getContext("2d");
    assert.deepEqual([headers.get("content-type"), headers.get("content-security-policy"), width, height], ["image/webp", "sandbox", 160, turned ? 256 : 100]);
    context.drawImage(await loadImage(bytes), 0, 0);
    const colour = (x, y) => { const [red, green, blue] = context.getImageData(width * x, height * y, 1, 1).data; return signs[(red > 128) * 4 + (green > 128) * 2 + (blue > 128)]; };
    assert.equal([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([x, y]) => colour(x, y)).join(" "), seen);
  }
});

test("previews are made in a few widths, never larger than the picture, and only sent again when they differ", async () => {
  const at = await store("bild.png", png(1000, 500)), widthAt = async (query) => sizeOf((await picture(`${at}/preview${query}`)).bytes).width;
  assert.deepEqual([await widthAt("?width=1"), await widthAt("?width=300"), await widthAt("?width=x"), await widthAt("?width=9999")], [160, 320, 640, 1000]);
  const { headers } = await picture(`${at}/preview`), etag = headers.get("etag"), again = await picture(`${at}/preview`, { "If-None-Match": etag });
  assert.deepEqual([again.status, again.bytes.length, (await picture(`${at}/preview?width=300`, { "If-None-Match": etag })).status], [304, 0, 200]);
  // A long screenshot does not fit into the format at this width.
  const { width, height } = sizeOf((await picture(`${await store("lang.png", png(720, 20_000))}/preview?width=640`)).bytes);
  assert.deepEqual([width, height], [590, 16_383]);
});

test("pictures of a PDF page and of an Office file are drawn, other parts of a file stay closed", async () => {
  const page = await store("seite.pdf", pdf(["Hallo"])), deck = await store("bilder.pptx", presentation([textBox("x")], { "ppt/media/gut.png": png(400, 200), "ppt/media/falsch.png": '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///etc/passwd"/></svg>' })), part = (name) => `${deck}/preview?width=320&part=${encodeURIComponent(name)}`;
  assert.deepEqual([sizeOf((await picture(`${page}/preview?page=1&width=400`)).bytes).width, sizeOf((await picture(part("ppt/media/gut.png"))).bytes).width], [480, 320]);
  for (const [status, name] of [[400, "ppt/slides/slide1.xml"], [400, "../../etc/passwd"], [400, "ppt/media/../slides/slide1.xml"], [404, "ppt/media/fehlt.png"], [415, "ppt/media/falsch.png"]]) await refused(status, part(name));
  await refused(415, `${deck}/preview`, /keine Bildvorschau/);
  await refused(400, `${page}/preview?part=ppt/media/gut.png`, /Nur Word/);
});

// ── Limits ──────────────────────────────────────────────────

test("a broken file or a wrong request gets a reason, and the next one works", async () => {
  const good = word(paragraph("Gut")), inside = good.lastIndexOf("word/document.xml", good.indexOf("PK\x01\x02")) + 17;
  for (const [name, bytes] of [["halb.pdf", pdf(["x"]).subarray(0, 200)], ["offen.docx", word("", { "word/document.xml": "<w:document><w:body><w:p" })], ["leer.pptx", presentation([])], ["loch.docx", Buffer.from(good).fill(7, inside, inside + 40)]]) {
    const { status, body } = await app.call("GET", `${await store(name, bytes)}/document`);
    assert.ok(status === 415 || (name === "leer.pptx" && body.slideCount === 0), `${name}: ${status} ${JSON.stringify(body)}`);
  }
  assert.equal((await document("gut.docx", good)).blockCount, 1);
  const [note, table] = [`/api/items/${(await app.call("POST", `/api/projects/${project}/items`, { title: "Ohne Datei", kind: "note" })).body.id}`, await store("t.csv", "a;b\n")];
  for (const what of ["document", "preview", "search?q=x", "marks?q=x&pages=1", "layer?page=1", "sheet.csv"]) { await refused(404, `${note}/${what}`, /keinen Dateianhang/); if (what !== "document") await refused(415, `${table}/${what}`); }
  assert.deepEqual(await ok(`${note}/text`), { text: null, pages: null, error: null, truncated: false });
  await refused(404, "/api/items/999999/document", /nicht gefunden/);
});

test("the readable text of a file is there, very long ones up to a limit", async () => {
  assert.deepEqual(await ok(`${await store("a.xml", "<a>eins</a>")}/text`), { text: "<a>eins</a>", pages: null, error: null, truncated: false });
  assert.match((await ok(`${await store("b.pdf", pdf(["Seite eins", "Seite zwei"]))}/text`)).text, /## Seite 2\nSeite zwei/);
  const { text: long, truncated } = await ok(`${await store("c.xml", `<a>${"ä".repeat(300_000)}</a>`)}/text`);
  assert.deepEqual([long.length, truncated], [200_000, true]);
});

test("hostile files are refused or cut while the app goes on answering", async () => {
  const box = "/Resources << /XObject << /X 5 0 R >> >>", loop = stream(`/Type /XObject /Subtype /Form /BBox [0 0 9 9] ${box}`, "/X Do /X Do");
  const cases = {
    "bombe.docx": [413, word("<w:p/>".repeat(3_000_000))], "tief.docx": [415, word("<w:tbl><w:tr><w:tc>".repeat(20_000) + "</w:tc></w:tr></w:tbl>".repeat(20_000))], "breit.xlsx": [200, workbook({ A: `<sheetData><row r="1">${"<c/>".repeat(1_000_000)}</row></sheetData>` })], "weit.xlsx": [200, workbook({ A: '<sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData>' })],
    "trenner.csv": [200, Buffer.alloc(5_000_000, ";")], "offen.csv": [200, Buffer.concat([Buffer.from('a;b\n"'), Buffer.alloc(5_000_000, "x\n")])], "kreis.pdf": [415, pdfOf(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1000000 /Kids [2 0 R 2 0 R] >>"])],
    "gliederung.pdf": [200, pdfOf(["<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] >>", "<< /First 5 0 R /Last 5 0 R >>", "<< /Title (x) /Next 5 0 R /First 5 0 R >>"])],
  };
  const pictures = { "riesig.png": [413, png(60_000, 60_000, undefined, Buffer.alloc(9)).subarray(0)], "seite.pdf": [200, onePage("0 0 9 9 re f", { box: "[0 0 1000000000 1000000000]" })], "formular.pdf": [200, onePage("/X Do", { resources: "/XObject << /X 5 0 R >>", objects: [loop] })] };
  const files = await Promise.all([[cases, "/document"], [pictures, "/preview"]].flatMap(([list, what]) => Object.entries(list).map(async ([name, [status, bytes]]) => [name, status, await store(name, bytes) + what])));
  let slowest = 0, busy = true;
  const watch = (async () => { while (busy) { const at = performance.now(); await fetch(`${app.base}/api/projects`).then((response) => response.arrayBuffer()); slowest = Math.max(slowest, performance.now() - at); } })();
  const answers = await Promise.all(files.map(async ([name, status, url]) => { const response = await fetch(app.base + url); await response.arrayBuffer(); return [name, status, response.status]; }));
  busy = false;
  await watch;
  for (const [name, status, given] of answers) assert.equal(given, status, name);
  assert.ok(slowest < 500, `the board waited ${Math.round(slowest)} ms`);
});

/** Files for the reading process without an app around it. */
function folder(t) {
  const files = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-files-"));
  t.after(() => fs.rmSync(files, { recursive: true, force: true }));
  return { files, add: (name, bytes) => { const sha = hash("sha256", bytes); fs.writeFileSync(path.join(files, sha), bytes); return { files, sha, mime: MIME[name] }; } };
}
/** Forms that draw each other a thousand million times. */
const endless = () => onePage("/X Do", { resources: "/XObject << /X 5 0 R >>", objects: Array.from({ length: 10 }, (_, n) => stream(`/Type /XObject /Subtype /Form /BBox [0 0 9 9] ${n < 9 ? `/Resources << /XObject << /X ${n + 6} 0 R >> >>` : ""}`, n < 9 ? "/X Do ".repeat(10) : "0 0 1 1 re f")) });

test("a file that never ends costs its process, not the app", async (t) => {
  const { files, add } = folder(t), slow = add("pdf", endless()), good = add("docx", word(paragraph("Danach")));
  // Finish the system capability check before advancing the reader deadline.
  assert.equal((await readFile({ op: "model", ...good }, files)).blockCount, 1);
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const drawn = readFile({ op: "picture", page: 1, width: 640, ...slow }, files), refusal = assert.rejects(drawn, { status: 422, message: "Die Vorschau hat zu lange gedauert." });
  await new Promise((done) => setImmediate(done)); // it is at work
  mock.timers.tick(30_000);
  await refusal;
  mock.timers.reset();
  assert.equal((await readFile({ op: "model", ...good }, files)).blockCount, 1);
});

test("a file that needs too much memory ends its process, not the app", (t) => {
  const { files, add } = folder(t), greedy = { op: "picture", page: 1, width: 640, ...add("pdf", onePage("0 0 1 1 re f ".repeat(3_000_000))) }, good = { op: "model", ...add("docx", word(paragraph("Danach"))) };
  // The limits of hosted accounts are reached sooner.
  const script = `import { readFile } from ${JSON.stringify(new URL("../src/server/reader.mjs", import.meta.url))}; for (const task of ${JSON.stringify([greedy, good])}) console.log(await readFile(task, "").then(({ blockCount }) => blockCount, ({ status, message }) => status + " " + message));`;
  const { stdout } = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, ASTWERK_ALPHA: "1" } });
  assert.deepEqual(stdout.toString().trim().split("\n"), ["422 Die Vorschau konnte nicht erstellt werden (zu groß oder beschädigt).", "1"], files);
});

test("the process that reads files may neither write nor start programs", { skip: process.platform !== "linux" }, async () => {
  await document("recht.docx", word(paragraph("x")));
  const children = fs.readFileSync(`/proc/${app.child.pid}/task/${app.child.pid}/children`, "utf8").trim().split(" "), commands = children.map((pid) => fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")).filter((command) => command.some((part) => part.endsWith("reader-process.mjs")));
  assert.ok(commands.length > 0 && commands.every((command) => command.includes("--permission")));
  assert.deepEqual([...new Set(commands.flat().filter((part) => part.startsWith("--allow")))], ["--allow-fs-read=*", "--allow-addons"]);
});

test("F03: a blocked reader dies with its board even on SIGKILL", { skip: process.platform !== "linux" }, async t => {
  if (spawnSync("/usr/bin/setpriv", ["--no-new-privs", "--pdeathsig", "KILL", "--", "/usr/bin/true"], { env: {} }).status !== 0)
    return t.skip("No Linux parent death signal helper");
  const { files } = folder(t), worker = path.join(files, "reader-process.mjs");
  for (const name of ["reader", "limiter", "limits", "errors"])
    fs.copyFileSync(path.join(ROOT, "src/server/" + name + ".mjs"), path.join(files, name + ".mjs"));
  // The replacement cannot process IPC or timers while blocked. Even a failed
  // assertion leaves only a bounded wait. Never signal a PID from /proc.
  fs.writeFileSync(worker, `process.once("message", () => {
    process.send({ value: process.pid });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    process.exit();
  });`);
  const owner = `import fs from "node:fs";
    import { readFile } from "./reader.mjs";
    const pid = await readFile({ op: "text" });
    fs.writeSync(1, String(pid));
    process.kill(process.pid, "SIGKILL");`;
  const { signal, stdout } = spawnSync(process.execPath, ["--input-type=module", "-e", owner], { cwd: files, timeout: 10000 });
  assert.equal(signal, "SIGKILL");
  assert.match(stdout.toString(), /^\d+$/);
  const active = () => {
    try { return fs.readFileSync(`/proc/${stdout}/cmdline`, "utf8").split("\0").includes(worker); }
    catch (error) { if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error; return false; }
  };
  for (let n = 0; n < 100 && active(); n++) await wait(10);
  assert.ok(!active(), "the blocked reader survived its board");
});

test("F03: a reader already reparented at startup ignores queued work", async t => {
  const { add } = folder(t), task = { op: "text", ...add("pdf", pdf(["Never read this"])) };
  const child = fork(new URL("../src/server/reader-process.mjs", import.meta.url), [], {
    env: { ASTWERK_READER_PARENT: "0" }, execArgv: [], silent: true, timeout: 5000,
  });
  t.after(() => child.kill());
  const answer = new Promise((resolve, reject) => child.once("error", reject).once("message", resolve)
    .once("exit", (code, signal) => resolve({ code, signal })));
  child.send(task, () => {});
  assert.deepEqual(await answer, { code: 0, signal: null });
});

test("an app without the package that draws shows everything but previews", async (t) => {
  const { files: root } = folder(t), link = (name) => fs.symlinkSync(path.join(ROOT, name), path.join(root, name));
  for (const name of ["src", "bin", "package.json", "skills"]) fs.cpSync(path.join(ROOT, name), path.join(root, name), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules"));
  for (const name of fs.readdirSync(path.join(ROOT, "node_modules"))) if (!["@napi-rs", "pdfjs-dist", ".bin"].includes(name)) link(`node_modules/${name}`);
  // This one looks for the package next to where it really is.
  fs.cpSync(path.join(ROOT, "node_modules/pdfjs-dist"), path.join(root, "node_modules/pdfjs-dist"), { recursive: true });
  const bare = await startInstance(root);
  t.after(() => bare.stop());
  const owner = (await bare.call("POST", "/api/projects", { name: "Ohne" })).body.id, at = await store("x.pdf", pdf(["Hallo Welt"]), { base: bare.base, owner }), get = async (what) => (await bare.call("GET", at + what));
  const [model, drawn, found, marks] = await Promise.all(["/document", "/preview", "/search?q=welt", "/marks?q=welt&pages=1"].map(get));
  assert.deepEqual([model.body.pageCount, drawn.status, drawn.body.error, found.body.matches, marks.body.pages[0].rects.length], [1, 501, "Vorschaubilder sind in dieser Installation nicht verfügbar.", 1, 1]);
});

// ── What is kept, and taking turns ──────────────────────────

test("what was made is kept within a limit, what was used longest ago goes first", (t) => {
  const { files: dir } = folder(t), file = (name) => cacheFile(dir, "links", name), limit = { bytes: 1000, files: 3 }, used = (at, hours) => { const when = new Date(Date.now() - hours * 3_600_000); fs.utimesSync(at, when, when); };
  for (const [name, hours] of [["alt", 30], ["benutzt", 20], ["neuer", 10]]) { writeCached(dir, file(name), Buffer.alloc(300), { bytes: 1000, files: Infinity }); used(file(name), hours); }
  const broken = `${file("x")}.tmp`;
  fs.writeFileSync(broken, "x"); used(broken, 2);
  assert.equal(readCached(file("benutzt")).length, 300);
  fs.utimesSync(file("benutzt"), new Date(), new Date());
  writeCached(dir, file("neu"), Buffer.alloc(300), limit);
  assert.deepEqual(["alt", "benutzt", "neuer", "neu"].map((name) => readCached(file(name)) !== null), [false, true, false, true]);
  assert.deepEqual([fs.existsSync(broken), prune(dir, limit), prune(path.join(dir, "leer"), limit)], [false, 600, 0]);
});

test("a damaged copy of a document is read again", async () => {
  const at = await store("kopie.docx", word(paragraph("Original"))), folderOf = path.join(app.dir, "previews", "documents"), before = new Set(fs.readdirSync(folderOf));
  const first = await ok(`${at}/document`), [name] = fs.readdirSync(folderOf).filter((each) => !before.has(each));
  fs.writeFileSync(path.join(folderOf, name), "{ kaputt");
  assert.deepEqual(await ok(`${at}/document`), first);
});

test("work waits in line up to a limit, one place for each account, and equal requests share it", async () => {
  const run = limiter(1, 3, "voll", { status: 429, fair: true }), order = [];
  let release;
  const first = run(() => new Promise((done) => { release = done; }), "a"), waiting = ["a", "b", "c"].map((key) => run(async () => order.push(key), key));
  for (const key of ["b", "d"]) await assert.rejects(run(() => assert.fail(), key), { status: 429, message: "voll" });
  release();
  await Promise.all([first, ...waiting]);
  assert.deepEqual(order, ["a", "b", "c"]);
  await assert.rejects(run(async () => { throw new Error("kaputt"); }), /kaputt/);
  assert.equal(await run(async () => "danach"), "danach");
  let made = 0;
  assert.deepEqual([...await Promise.all([once("x", () => ++made), once("x", () => ++made)]), await once("x", () => ++made)], [1, 1, 2]);
});

test("PDF annotation links keep repeated words and page-relative rectangles across Markdown", () => {
  const sha = "a".repeat(64), label = "Foto [1].pdf", page = 1;
  const text = passageBody({ sha, label, page, quote: "light", at: 11, color: "sky" });
  const area = passageBody({ sha, label, page, rect: [500, 300, 2400, 900], color: "rose", comment: "Top left" });
  const [word, region] = passagesOf(text + "\n\n" + area);
  assert.equal(word.color, "sky");
  assert.deepEqual(locate("light then light", word), [11, 16]);
  assert.deepEqual(locate("light alone", word), [0, 5]);
  assert.deepEqual(region.rect, [500, 300, 2400, 900]);
  assert.equal(region.comment, "Top left");
  assert.equal(region.color, "rose");
  assert.equal(passagesOf(area.replace("2400", "9999"))[0].rect, undefined);
});
