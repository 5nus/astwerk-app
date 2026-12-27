// Word documents as a list of blocks: headings, paragraphs with their basic
// formatting, lists and tables.
import { isMath, isNote, isOn, wordContent } from "./word-content.mjs";
import { UserError } from "./errors.mjs";
import { MEDIA, after, append, outward, points, propertiesOf, windowOf } from "./office-model.mjs";

const BLOCKS = 20_000, WINDOW = 400, WIDEST = 1000;
const MARKS = { "w:b": "bold", "w:i": "italic", "w:u": "underline", "w:strike": "strike", "w:dstrike": "strike" };
const SIGNS = { "w:tab": "\t", "w:br": "\n", "w:cr": "\n", "w:noBreakHyphen": "\u2011" };
/** Elements around text that belongs to the document. Deleted text and text moved away have others. */
const AROUND = new Set(["w:ins", "w:smartTag", "w:sdt", "w:sdtContent", "w:fldSimple", "w:customXml", "w:moveTo"]), AROUND_BLOCKS = new Set(["w:sdt", "w:sdtContent", "w:customXml", "w:ins"]);
const PICTURES = new Set(["w:drawing", "w:pict", "mc:AlternateContent"]);
const valueOf = (element, name) => element?.child(name)?.get("val") ?? null;

const stylesOf = (styles) => new Map((styles?.all("w:style") ?? []).map((style) => {
  const paragraph = style.child("w:pPr");
  return [style.get("styleId"), { name: valueOf(style, "w:name") ?? "", base: valueOf(style, "w:basedOn"), outline: valueOf(paragraph, "w:outlineLvl"), numbering: paragraph?.child("w:numPr") }];
}));
/** list → level → its format, such as "decimal" or "bullet". */
function numberingOf(office) {
  const root = office.xml("word/numbering.xml");
  const kinds = new Map((root?.all("w:abstractNum") ?? []).map((kind) => [kind.get("abstractNumId"), new Map(kind.children("w:lvl").map((level) => [level.get("ilvl"), valueOf(level, "w:numFmt") ?? "decimal"]))]));
  return new Map((root?.all("w:num") ?? []).map((list) => [list.get("numId"), kinds.get(valueOf(list, "w:abstractNumId"))]));
}

function headingLevel(own, style, styles) {
  const level = (outline) => (outline !== null && Number(outline) < 6 ? Number(outline) + 1 : null);
  let found = level(own);
  for (let depth = 0; !found && style && depth < 10; depth++) {
    found = /^title$/i.test(style.name) ? 1 : Number(/^heading\s*([1-6])$/i.exec(style.name)?.[1]) || level(style.outline);
    style = styles.get(style.base);
  }
  return found;
}
function formatOf(properties) {
  const format = {}, raised = valueOf(properties, "w:vertAlign");
  for (const [name, mark] of Object.entries(MARKS)) if (isOn(properties?.child(name))) format[mark] = true;
  // Some programs, such as LibreOffice, lift the text instead.
  const lift = raised ? 0 : Number(valueOf(properties, "w:position") ?? 0);
  if (raised === "superscript" || lift > 0) format.superscript = true;
  if (raised === "subscript" || lift < 0) format.subscript = true;
  return format;
}

/** `office`: the opened file. Returns what answers a request for { offset, limit }. */
export function openWord(office) {
  const body = office.xml("word/document.xml")?.first("w:body");
  if (!body) throw new UserError("Das Word-Dokument enthält keinen Textkörper.", 415);
  const relations = office.relations("word/document.xml"), sheet = office.xml("word/styles.xml"), styles = stylesOf(sheet), numbering = numberingOf(office);
  const content = wordContent(office, relations, sheet), { shownChildren, firstShown } = content;
  let count = 0, truncated = false;
  function wrapped(parent, name) {
    return parent.elements.flatMap(child => child.name === name ? [child] : AROUND_BLOCKS.has(child.name) ? wrapped(child, name) : []);
  }

  function pictureOf(element) {
    const source = firstShown(element, "a:blip") ?? firstShown(element, "v:imagedata"), relation = relations.get(source?.reference("embed") ?? source?.reference());
    if (!relation || relation.external || !MEDIA.test(relation.target)) return null;
    const about = firstShown(element, "wp:docPr"), size = firstShown(element, "wp:extent");
    return { image: relation.target, alt: about?.get("descr") || about?.get("title") || null, width: points(size?.get("cx")), height: points(size?.get("cy")) };
  }
  function listOf(numbered) {
    const id = valueOf(numbered, "w:numId"), level = valueOf(numbered, "w:ilvl") ?? "0", format = numbering.get(id)?.get(level) ?? "decimal";
    return id && id !== "0" && format !== "none" ? { level: Number(level), ordered: format !== "bullet", format, id } : null;
  }
  function paragraph(element) {
    const own = element.child("w:pPr"), style = styles.get(valueOf(own, "w:pStyle")), runs = [];
    let breaks = false;
    const read = (parent, format) => {
      for (const each of shownChildren(parent)) {
        if (AROUND.has(each.name)) read(each, format);
        else if (isMath(each) || each.name === "mc:AlternateContent") append(runs, content.read(each), format);
        else if (each.name === "w:hyperlink") {
          const relation = relations.get(each.reference()), href = relation?.external && outward(relation.target), anchor = each.get("anchor");
          read(each, { ...format, ...(href ? { href } : anchor && { anchor }) });
        } else if (each.name === "w:r") {
          const shown = { ...format, ...formatOf(each.child("w:rPr")) };
          for (const part of shownChildren(each)) {
            if (part.name === "w:br" && part.get("type") === "page") breaks = true;
            else if (PICTURES.has(part.name)) {
              const picture = pictureOf(part), label = content.read(part).trim();
              if (picture) runs.push(picture);
              if (label) append(runs, label, shown);
              if (!picture && !label) truncated = true;
            }
            else if (isNote(part) || isMath(part)) append(runs, content.read(part), shown);
            else append(runs, part.name === "w:t" ? content.read(part) : SIGNS[part.name], shown);
          }
        }
      }
    };
    read(element, {});
    const level = headingLevel(valueOf(own, "w:outlineLvl"), style, styles), align = valueOf(own, "w:jc"), list = listOf(own?.child("w:numPr") ?? style?.numbering);
    const block = { ...(level ? { type: "heading", level } : { type: "paragraph" }), runs, ...(style?.name && !level && { style: style.name }),
      ...(align && !["left", "start"].includes(align) && { align: { both: "justify", end: "right" }[align] ?? align }), ...(list && { list }) };
    return breaks ? [block, { type: "pageBreak" }] : [block];
  }
  function table(element) {
    const above = new Map(); // column → the cell that goes on below
    const rows = wrapped(element, "w:tr").map((row) => {
      const cells = [];
      let column = 0;
      for (const each of wrapped(row, "w:tc")) {
        const own = each.child("w:tcPr"), span = Number(valueOf(own, "w:gridSpan")) || 1, merged = own?.child("w:vMerge"), over = merged && merged.get("val") !== "restart" && above.get(column);
        if (over) over.rowSpan = (over.rowSpan ?? 1) + 1;
        else {
          const cell = { blocks: blocksOf(each), ...(span > 1 && { colSpan: span }) };
          cells.push(cell);
          if (merged) above.set(column, cell); else above.delete(column);
        }
        column += span;
      }
      return cells;
    });
    return { type: "table", rows };
  }
  function blocksOf(parent) {
    const blocks = [];
    for (const each of shownChildren(parent)) {
      if (AROUND_BLOCKS.has(each.name)) { blocks.push(...blocksOf(each)); continue; }
      if (each.name !== "w:p" && each.name !== "w:tbl" && !isMath(each)) continue;
      if (count >= BLOCKS) { truncated = true; break; }
      count++;
      if (isMath(each)) blocks.push({ type: "paragraph", runs: [{ text: content.read(each) }] });
      else if (each.name === "w:p") blocks.push(...paragraph(each)); else blocks.push(table(each));
    }
    return blocks;
  }

  const all = blocksOf(body), properties = propertiesOf(office);
  for (const text of content.endNotes()) {
    if (count++ >= BLOCKS) { truncated = true; break; }
    all.push({ type: "paragraph", runs: [{ text }] });
  }
  truncated ||= content.incomplete;
  const pictures = (blocks) => blocks.flatMap(({ runs = [], rows = [] }) => [...runs.flatMap(({ image }) => image ?? []), ...rows.flat().flatMap((cell) => pictures(cell.blocks))]);
  return (request) => {
    const { offset, limit } = windowOf(request, WINDOW, WIDEST), blocks = all.slice(offset, offset + limit);
    return { kind: "docx", properties, blocks, images: [...new Set(pictures(blocks))], blockCount: all.length, offset, limit, nextOffset: after(offset + limit, all.length), truncated };
  };
}
