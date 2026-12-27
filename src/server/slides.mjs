// Presentations as slides with the place of every text, picture and table.
import { UserError } from "./errors.mjs";
import { MEDIA, after, append, points, propertiesOf, windowOf, wordsOf } from "./office-model.mjs";

const SLIDES = 1000, WINDOW = 24, WIDEST = 60;
const TITLES = new Set(["title", "ctrTitle"]);
/** Where a placeholder stands if its layout does not say so for its own type. */
const LIKE = { ctrTitle: "title", subTitle: "body" };

/** The frame of a shape as { x, y, w, h }, or null. */
function frameOf(transform) {
  const at = transform?.child("a:off")?.attributes, size = transform?.child("a:ext")?.attributes;
  return at && size ? { x: Number(at.x), y: Number(at.y), w: Number(size.cx), h: Number(size.cy) } : null;
}
const placeholderOf = (shape) => shape.elements.find(({ name }) => name.startsWith("p:nv"))?.first("p:ph");
const typeOf = (placeholder) => placeholder?.get("type") ?? "body";

function placeholders(office, part) {
  const frames = new Map();
  for (const shape of (part && office.xml(part)?.first("p:spTree")?.all("p:sp")) || []) {
    const placeholder = placeholderOf(shape), frame = frameOf(shape.child("p:spPr")?.child("a:xfrm"));
    if (placeholder && frame) frames.set(`#${placeholder.get("idx")}`, frame).set(typeOf(placeholder), frame);
  }
  return frames;
}

function formatOf({ b, i, u, strike, sz } = {}) {
  const isOn = (value) => value !== undefined && !["0", "false", "off", "none"].includes(value);
  return { ...(isOn(b) && { bold: true }), ...(isOn(i) && { italic: true }), ...(u && u !== "none" && { underline: true }), ...(strike && strike !== "noStrike" && { strike: true }), ...(sz && { size: Number(sz) / 100 }) };
}
function paragraphsOf(text) {
  const paragraphs = (text?.children("a:p") ?? []).map((element) => {
    const runs = [], own = element.child("a:pPr"), level = own?.attributes.lvl;
    for (const each of element.elements) {
      if (each.name === "a:br") append(runs, "\n", {});
      else if (each.name === "a:r" || each.name === "a:fld") append(runs, each.child("a:t")?.text, formatOf(each.child("a:rPr")?.attributes));
    }
    const bullet = own?.child("a:buNone") ? false : own?.child("a:buAutoNum") ? "number" : own?.child("a:buChar") ? "char" : undefined;
    return { runs, ...(level && { level: Number(level) }), ...(bullet !== undefined && { bullet }) };
  });
  // Empty paragraphs at the end say nothing.
  return paragraphs.slice(0, paragraphs.findLastIndex(({ runs }) => runs.some(({ text: words }) => words.trim())) + 1);
}

/** How the inside of a group lies on the slide. */
function within(group, place) {
  const transform = group.child("p:grpSpPr")?.child("a:xfrm"), outer = frameOf(transform), at = transform?.child("a:chOff")?.attributes, { cx, cy } = transform?.child("a:chExt")?.attributes ?? {};
  if (!outer || !at || !Number(cx) || !Number(cy)) return place;
  return ({ x, y, w, h }) => place({ x: outer.x + ((x - at.x) * outer.w) / cx, y: outer.y + ((y - at.y) * outer.h) / cy, w: (w * outer.w) / cx, h: (h * outer.h) / cy });
}

/** What a shape holds, or null for lines, decoration and empty boxes. */
function contentOf(shape, relations) {
  if (shape.name === "p:pic") {
    const relation = relations.get(shape.first("a:blip")?.reference("embed"));
    return relation && !relation.external && MEDIA.test(relation.target) ? { type: "image", image: relation.target, alt: shape.first("p:cNvPr")?.get("descr") || null } : null;
  }
  if (shape.name === "p:graphicFrame") {
    const table = shape.first("a:tbl"), kind = shape.first("a:graphicData")?.get("uri") ?? "";
    if (table) return { type: "table", rows: table.children("a:tr").map((row) => row.children("a:tc").map((cell) => wordsOf(paragraphsOf(cell.child("a:txBody"))))) };
    return { type: /chart/.test(kind) ? "chart" : /diagram/.test(kind) ? "diagram" : "object" };
  }
  const paragraphs = paragraphsOf(shape.child("p:txBody"));
  return paragraphs.length ? { type: "text", paragraphs } : null;
}
function shapesOf(tree, relations, inherited, place = (frame) => frame) {
  return (tree?.elements ?? []).flatMap((shape) => {
    if (shape.name === "p:grpSp") return shapesOf(shape, relations, inherited, within(shape, place));
    const content = ["p:sp", "p:pic", "p:graphicFrame", "p:cxnSp"].includes(shape.name) && contentOf(shape, relations);
    if (!content) return [];
    const { type, ...rest } = content, placeholder = placeholderOf(shape), own = frameOf(shape.child("p:spPr")?.child("a:xfrm") ?? shape.child("p:xfrm")) ?? (placeholder && inherited(placeholder)), frame = own && place(own);
    return [{ type, placeholder: placeholder ? typeOf(placeholder) : null, ...(frame && { x: points(frame.x), y: points(frame.y), width: points(frame.w), height: points(frame.h) }), ...rest }];
  });
}

/** `office`: the opened file. Returns what answers a request for { offset, limit }. */
export function slideParts(office) {
  const main = "ppt/presentation.xml", presentation = office.xml(main);
  if (!presentation) throw new UserError("Die Präsentation ist beschädigt.", 415);
  const relations = office.relations(main), size = presentation.first("p:sldSz")?.attributes, ids = presentation.first("p:sldIdLst")?.children("p:sldId") ?? [];
  const parts = ids.slice(0, SLIDES).map(id => relations.get(id.reference())).filter(rel => rel && !rel.external && office.has(rel.target)).map(rel => rel.target);
  if (new Set(parts).size !== parts.length) throw new UserError("Die Präsentation ist beschädigt.", 415);
  return { parts, size, truncated: ids.length > parts.length };
}

export function openSlides(office) {
  const { parts, size, truncated } = slideParts(office), known = new Map();
  const partOf = (from, type) => [...from.values()].find((relation) => relation.type === type && !relation.external)?.target;
  const framesOf = (part) => { if (!known.has(part)) known.set(part, placeholders(office, part)); return known.get(part); };

  function slideOf(part, number) {
    const slide = office.xml(part), own = office.relations(part), layout = partOf(own, "slideLayout"), sources = [layout, layout && partOf(office.relations(layout), "slideMaster")].map(framesOf);
    const inherited = (placeholder) => { const type = typeOf(placeholder); for (const frames of sources) { const frame = frames.get(`#${placeholder.get("idx") ?? ""}`) ?? frames.get(type) ?? frames.get(LIKE[type]); if (frame) return frame; } return null; };
    const shapes = shapesOf(slide.first("p:spTree"), own, inherited), notes = partOf(own, "notesSlide");
    const spoken = ((notes && office.xml(notes)?.first("p:spTree")?.all("p:sp")) || []).filter((shape) => typeOf(placeholderOf(shape)) === "body").map((shape) => wordsOf(paragraphsOf(shape.child("p:txBody"))).trim());
    return { number, hidden: slide.elements[0]?.attributes.show === "0", title: wordsOf(shapes.find(({ placeholder }) => TITLES.has(placeholder))?.paragraphs).trim() || null, shapes, notes: spoken.filter(Boolean).join("\n\n") || null };
  }
  const about = { kind: "pptx", properties: propertiesOf(office), width: points(size?.cx) ?? 720, height: points(size?.cy) ?? 405 };
  const thumbnail = ["jpeg", "jpg", "png"].map((type) => `docProps/thumbnail.${type}`).find(office.has) ?? null;
  return (request) => {
    const { offset, limit } = windowOf(request, WINDOW, WIDEST), slides = parts.slice(offset, offset + limit).map((part, k) => slideOf(part, offset + k + 1));
    return { ...about, slides, slideCount: parts.length, offset, limit, nextOffset: after(offset + limit, parts.length), thumbnail, truncated };
  };
}
