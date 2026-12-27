// The same visible Word content feeds the preview and the text reader.
// Never expand references inline: a note can occur many times or refer to itself.
const hidden = new Set(["w:del", "w:moveFrom", "w:instrText", "w:delInstrText", "w:delText", "mc:Fallback",
  "w:sdtPr", "w:rPr", "w:pPr", "w:tblPr", "w:tcPr", "w:trPr", "w:sectPr"]);
const signs = new Map([["w:tab", "\t"], ["w:br", "\n"], ["w:cr", "\n"], ["w:noBreakHyphen", "\u2011"], ["a:br", "\n"], ["a:tab", "\t"]]);
const notes = new Map([["w:footnoteReference", "footnote"], ["w:endnoteReference", "endnote"]]);
export const isNote = node => notes.has(node.name);
export const isMath = node => node.name === "m:oMath" || node.name === "m:oMathPara";
export const isOn = node => !!node && !["0", "false", "off", "none"].includes(node.get("val") ?? "true");

const hidesText = props => !!props && ["w:vanish", "w:webHidden", "w:specVanish"].some(name => isOn(props.child(name)));
function visibility(styles) {
  const bases = new Map((styles?.all("w:style") ?? []).map(style => [style.get("styleId"), {
    hidden: hidesText(style.child("w:rPr")), base: style.child("w:basedOn")?.get("val"),
  }]));
  function visible(node) {
    if (hidden.has(node.name)) return false;
    const run = node.name === "w:r" || node.name === "m:r";
    if (!run && node.name !== "w:p") return true;
    const props = node.child(run ? "w:rPr" : "w:pPr");
    if (run && hidesText(props)) return false;
    let id = props?.child(run ? "w:rStyle" : "w:pStyle")?.get("val");
    for (let depth = 0; id && bases.has(id); depth++) {
      const style = bases.get(id);
      if (style.hidden || depth >= 64) return false;
      id = style.base;
    }
    return true;
  }
  function shownChildren(node) {
    if (node.name === "mc:AlternateContent") {
      const choice = node.child("mc:Choice");
      return choice ? [choice] : [];
    }
    return node.elements.filter(visible);
  }
  function firstShown(node, name) {
    for (const part of shownChildren(node)) {
      const found = part.name === name ? part : firstShown(part, name);
      if (found) return found;
    }
    return null;
  }
  return { shownChildren, firstShown };
}

function readNotes(office, relations, kind) {
  const part = [...relations.values()].find(link => link.type === kind + "s");
  const byId = new Map();
  if (!part || part.external || !/^word\/(?:[^/\\]+\/)*[^/\\]+\.xml$/i.test(part.target)) return byId;
  const container = office.xml(part.target)?.child("w:" + kind + "s");
  for (const note of container?.children("w:" + kind) ?? []) {
    if ((note.get("type") ?? "normal") !== "normal") continue;
    const id = note.get("id");
    byId.set(id, byId.has(id) ? null : note);
  }
  return byId;
}

/** Collect only linked notes referenced by visible text, once in reading order. */
export function wordContent(office, relations, styles = office.xml("word/styles.xml")) {
  const { shownChildren, firstShown } = visibility(styles);
  const parts = new Map(), cited = new Map();
  let incomplete = false, inNote = false;
  function reference(node) {
    const kind = notes.get(node.name), id = node.get("id");
    if (inNote || !/^\d{1,10}$/.test(id)) { incomplete = true; return "[?]"; }
    const label = "[" + (kind === "footnote" ? "F" : "E") + id + "]";
    if (!parts.has(kind)) parts.set(kind, readNotes(office, relations, kind));
    const note = parts.get(kind).get(id);
    if (note) cited.set(label, note);
    else incomplete = true;
    return label;
  }
  // Text only. Common formula constructs retain their grouping, and the
  // reader still warns that the original typesetting is unavailable.
  function read(node) {
    const { name } = node;
    if (isNote(node)) return reference(node);
    if (signs.has(name)) return signs.get(name);
    if (name === "w:t" || name === "m:t" || name === "a:t") return node.content.filter(text => typeof text === "string").join("");
    if (isMath(node)) incomplete = true;
    const text = shownChildren(node).map(read).join("");
    switch (name) {
      case "w:p": case "a:p": return text + "\n";
      case "m:num": return "(" + text + ")/";
      case "m:den": return "(" + text + ")";
      case "m:sup": return "^(" + text + ")";
      case "m:sub": return "_(" + text + ")";
      case "m:rad": return "√(" + text + ")";
      case "m:deg": return text ? "[" + text + "]" : "";
      default: return text;
    }
  }
  function* endNotes() {
    inNote = true;
    for (const [label, note] of cited) yield label + " " + read(note).trim();
  }
  return { read, endNotes, shownChildren, firstShown, get incomplete() { return incomplete; } };
}

export function wordText(office) {
  const body = office.xml("word/document.xml")?.first("w:body");
  if (!body) return "";
  const content = wordContent(office, office.relations("word/document.xml"));
  const text = [content.read(body).trim(), ...content.endNotes()];
  if (content.incomplete) text.push("(… gekürzt)");
  return text.join("\n");
}
