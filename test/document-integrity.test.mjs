import assert from "node:assert/strict";
import { test } from "node:test";
import { MIME, paragraph, presentation, relations, textBox, word, workbook } from "./files.mjs";
import { zipWrite } from "../src/server/zip.mjs";
import { textOf } from "../src/server/file-text.mjs";
import { ODS } from "../src/server/file-types.mjs";
import { openOffice } from "../src/server/office.mjs";
import { openWord } from "../src/server/word.mjs";
import { openWorkbook, columnName } from "../src/server/sheets.mjs";
import { csvOf, openSheets } from "../src/server/tables.mjs";
import { parseBibtex, toBibtex } from "../src/server/bibtex.mjs";

test("F07: duration values keep whole days, clock times wrap", async () => {
  const values = [14.5, 38.5, 38.5, 38.5];
  const bytes = workbook({ Hours: '<sheetData><row r="1">' + values.map((n, i) =>
    `<c s="${[0,0,1,2][i]}"><v>${n/24}</v></c>`).join("") + "</row></sheetData>" },
    { "xl/styles.xml": '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[h]:mm"/></numFmts><cellXfs><xf numFmtId="46"/><xf numFmtId="164"/><xf numFmtId="21"/></cellXfs></styleSheet>' });
  const book = openWorkbook(bytes);
  assert.deepEqual(openSheets(book)().sheet.rows[0].cells.map(c => c.value), ["14:30:00", "38:30:00", "38:30:00", "14:30:00"]);
  assert.match(csvOf(book).csv, /38:30:00;38:30:00/);
  assert.match((await textOf(bytes, MIME.xlsx)).text, /38:30:00/);
});

const od = body => zipWrite([["content.xml", `<office:document-content><office:body>${body}</office:body></office:document-content>`]]);
test("F08: ODS repeated rows, values and empty cells retain their places", async () => {
  const row = '<table:table-row table:number-rows-repeated="2"><table:table-cell><text:p>Jan</text:p></table:table-cell><table:table-cell table:number-columns-repeated="3"><text:p>5</text:p></table:table-cell><table:table-cell/><table:table-cell><text:p>15</text:p></table:table-cell></table:table-row>';
  const bytes = od(`<table:table table:name="Data">${row}</table:table>`);
  assert.deepEqual((await textOf(bytes, ODS)).text.split("\n").slice(-2), Array(2).fill("Jan\t5\t5\t5\t\t15"));
  await assert.rejects(textOf(od(row.replace('repeated="2"', 'repeated="900000000"')), ODS), { status: 413 });
});

test("F09: deleted text, field instructions and fallback duplicates are excluded", async () => {
  const bytes = word('<w:p><w:del><w:r><w:delText>old</w:delText></w:r></w:del><w:moveFrom><w:r><w:t>moved</w:t></w:r></w:moveFrom><w:r><w:instrText>PAGEREF</w:instrText><w:t>new</w:t></w:r><mc:AlternateContent><mc:Choice><w:t>!</w:t></mc:Choice><mc:Fallback><w:t>!</w:t></mc:Fallback></mc:AlternateContent></w:p>');
  assert.equal((await textOf(bytes, MIME.docx)).text, "new!");
  assert.equal((await textOf(od("<text:tracked-changes><text:p>private</text:p></text:tracked-changes><text:p>kept</text:p>"), MIME.odt)).text, "kept");
});

test("F10: Word form rows and cells survive, unsupported math is flagged", () => {
  const wrap = s => `<w:sdt><w:sdtContent>${s}</w:sdtContent></w:sdt>`, cell = s => `<w:tc>${paragraph(s)}</w:tc>`;
  const bytes = word(`<w:tbl>${wrap("<w:tr>" + cell("A") + wrap(cell("B")) + "</w:tr>")}</w:tbl><w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>`);
  const model = openWord(openOffice(bytes))({});
  assert.deepEqual(model.blocks[0].rows[0].map(c => c.blocks[0].runs[0].text), ["A", "B"]);
  assert.equal(model.truncated, true);
});

test("F11: wide Excel text and CSV keep column 1200, preview reports clipping", async () => {
  const bytes = workbook({ Data: `<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="${columnName(1199)}1"><v>42</v></c></row></sheetData>` });
  const book = openWorkbook(bytes);
  assert.equal(openSheets(book)().sheet.truncatedColumns, true);
  assert.equal(csvOf(book).csv.trim().split(";")[1199], "42");
  assert.equal((await textOf(bytes, MIME.xlsx)).text.split("\t")[1199], "42");
});

test("F12: slide order, visibility and notes follow the presentation", async () => {
  const bytes = presentation([textBox("First"), [textBox("Second"), 'show="0"']], {
    "ppt/slides/_rels/slide2.xml.rels": relations(["n", "notesSlide", "../notesSlides/notesSlide1.xml"]),
    "ppt/notesSlides/notesSlide1.xml": `<p:notes><p:spTree>${textBox("Spoken", "", {kind: "body"})}</p:spTree></p:notes>`,
  });
  assert.match((await textOf(bytes, MIME.pptx)).text, /Folie 1.*First.*Spoken.*Folie 2.*ausgeblendet.*Second/s);
});

test("F13: missing title, crossref, others and simple math survive import/export", () => {
  const records = parseBibtex(String.raw`@misc{din,year=2018,note={DIN 4109}}
@inproceedings{doe,author={Doe, Jane and others},title={$\alpha$ decay},crossref={x}}
@book{x,title={Proceedings},year=2001,volume=3}`);
  assert.equal(records.length, 3);
  assert.equal(records[1].author.length, 1);
  assert.equal(records[1]["container-title"], "Proceedings");
  assert.equal(records[1].issued["date-parts"][0][0], 2001);
  assert.equal(records[1].volume, "3");
  assert.ok(toBibtex([{ id: 1, title: records[1].title, bibliography: records[1] }]).includes(String.raw`$\alpha$`));
});

test("F13: missing, ambiguous and circular references fail explicitly", () => {
  for (const other of ["", "@book{b,crossref={a}}", "@book{b,title={A}} @book{b,title={B}}"])
    assert.throws(() => parseBibtex("@book{a,crossref={b}} " + other), /crossref/);
  const output = toBibtex([{ id: 2, title: String.raw`NASA $\input{file}$`, bibliography: {} }]);
  assert.match(output, /\{NASA\}/);
  assert.ok(!output.includes(String.raw`\input`));
});

test("F08/F09: formatting indentation is ignored, intentional blanks survive", async () => {
  const bytes = word("<w:p>\n   <w:r><w:t>one</w:t><w:t> </w:t><w:t>two</w:t></w:r>\n   <w:r><w:t>!</w:t></w:r></w:p>");
  assert.equal((await textOf(bytes, MIME.docx)).text, "one two!");
  const row = '<table:table-row table:number-rows-repeated="3"><table:table-cell/></table:table-row>';
  const cell = '<table:table-row><table:table-cell/><table:table-cell><text:p>5</text:p></table:table-cell></table:table-row>';
  assert.equal((await textOf(od('<table:table table:name="Data">' + row + cell + '</table:table>'), ODS)).text, "## Data\n\n\n\n\t5");
});

const noteRef = (id, kind = "footnote") => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`;
const note = (id, text, kind = "footnote") => `<w:${kind} w:id="${id}">${paragraph(text)}</w:${kind}>`;
const noteFile = (body, footnotes, endnotes = "", remote = false) => word(body, {
  "word/_rels/document.xml.rels": relations(["f", "footnotes", "notes/foot.xml", remote], ["e", "endnotes", "endnotes.xml"]),
  "word/notes/foot.xml": `<w:footnotes>${footnotes}</w:footnotes>`,
  "word/endnotes.xml": `<w:endnotes>${endnotes}</w:endnotes>`,
});
const wordViews = async bytes => [JSON.stringify(openWord(openOffice(bytes))({}).blocks), (await textOf(bytes, MIME.docx)).text];

test("F10/F09: Word text boxes, referenced notes and formula text survive exactly once in both readers", async () => {
  const box = `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wps:txbx><w:txbxContent>${paragraph("Frist 31. März")}</w:txbxContent></wps:txbx></wp:inline></w:drawing></mc:Choice>
    <mc:Choice>${paragraph("alternative")}</mc:Choice><mc:Fallback>${paragraph("fallback")}</mc:Fallback></mc:AlternateContent></w:r></w:p>`;
  const refs = `<w:p>${noteRef(2)}${noteRef(2)}${noteRef(2, "endnote")}<w:del>${noteRef(3)}</w:del></w:p>`;
  const math = "<w:p><m:oMathPara><m:oMath><m:r><m:t>E=mc</m:t></m:r></m:oMath></m:oMathPara></w:p>";
  const bytes = noteFile(box + refs + math, note(2, "nur bei Zahlung bis Mai") + note(3, "deleted") + note(4, "orphan"), note(2, "Endnote im Vertrag", "endnote"));
  for (const view of await wordViews(bytes)) {
    for (const content of ["Frist 31. März", "nur bei Zahlung bis Mai", "Endnote im Vertrag", "E=mc"])
      assert.equal(view.split(content).length, 2, content);
    assert.doesNotMatch(view, /alternative|fallback|deleted|orphan/);
  }
  const read = openWord(openOffice(bytes));
  assert.match(JSON.stringify(read({ offset: 3, limit: 1 }).blocks), /Zahlung/);
  assert.match(JSON.stringify(read({ offset: 4, limit: 1 }).blocks), /Endnote/);
});

test("F09/F10: references to hidden, moved or external notes never reveal their bodies", async () => {
  const body = `<w:p><w:moveFrom>${noteRef(1)}</w:moveFrom><w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t><w:footnoteReference w:id="2"/></w:r>
    <w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>shown</w:t></w:r>${noteRef(8)}</w:p>`;
  for (const view of await wordViews(noteFile(body, note(1, "private") + note(2, "secret")))) {
    assert.match(view, /shown/);
    assert.doesNotMatch(view, /private|secret/);
  }
  const external = noteFile(`<w:p>${noteRef(1)}</w:p>`, note(1, "private"), "", true);
  for (const view of await wordViews(external)) assert.doesNotMatch(view, /private/);
  assert.equal(openWord(openOffice(external))({}).truncated, true);
});

test("F10: formula groups and repeated note references remain readable and bounded", async () => {
  const math = "<m:oMath><m:f><m:num><m:r><m:t>A</m:t></m:r></m:num><m:den><m:sSup><m:e><m:r><m:t>B</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:den></m:f></m:oMath>";
  const bytes = noteFile(`<w:p>${math}${noteRef(9).repeat(1000)}</w:p>`, `<w:footnote w:id="9"><w:p>${noteRef(9)}</w:p>${paragraph("abc".repeat(10_000))}</w:footnote>`);
  for (const view of await wordViews(bytes)) {
    assert.ok(view.includes("(A)/(B^(2))"));
    assert.ok(view.length < 45_000, view.length);
    assert.ok(view.includes("abc".repeat(10_000)));
  }
});

test("F09: inherited hidden Word styles and alternatives cannot disclose text", async () => {
  const styles = '<w:styles><w:style w:styleId="invisible"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:styleId="child"><w:basedOn w:val="invisible"/></w:style></w:styles>';
  const bytes = word('<w:p><w:r><w:rPr><w:rStyle w:val="child"/></w:rPr><w:t>private</w:t></w:r><w:r><w:t>shown</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="invisible"/></w:pPr><w:r><w:t>secret</w:t></w:r></w:p>', { "word/styles.xml": styles });
  for (const view of await wordViews(bytes)) {
    assert.match(view, /shown/);
    assert.doesNotMatch(view, /private|secret/);
  }
});

test("F09/F10: damaged or excessively nested Office text fails with an explicit document error", async () => {
  for (const body of ["<w:p><w:del></w:r></w:p>", "<w:p>", "<w:sdt>".repeat(4000) + "</w:sdt>".repeat(4000)]) {
    const bytes = word(body);
    assert.throws(() => openWord(openOffice(bytes)), { status: 415 });
    await assert.rejects(textOf(bytes, MIME.docx), { status: 415 });
  }
});
