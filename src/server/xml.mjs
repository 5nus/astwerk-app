// Reads the XML inside Office files. It is written by programs and well-formed;
// entities are the five predefined ones and character references. Nothing is
// ever fetched or expanded.
import { UserError } from "./errors.mjs";
import { alpha } from "./limits.mjs";

/** More elements than this are refused instead of exhausting the memory. */
const MOST = () => (alpha() ? 100_000 : 1_500_000);
const ENTITY = { __proto__: null, amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const damaged = () => new UserError("Beschädigtes Dokument (XML nicht lesbar).", 415);

export const decodeXml = (text) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (whole, hex, decimal, name) => {
  if (name) return ENTITY[name] ?? whole;
  const code = hex ? parseInt(hex, 16) : Number(decimal);
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
});

export class Element {
  constructor(name) { Object.assign(this, { name, attributes: {}, content: [] }); }
  get elements() { return this.content.filter((each) => each instanceof Element); }
  children(name) { return this.elements.filter((each) => each.name === name); }
  child(name) { return this.elements.find((each) => each.name === name) ?? null; }
  /** Elements of that name at any depth, not those inside one already found. */
  all(name) { return this.elements.flatMap((each) => (each.name === name ? [each] : each.all(name))); }
  first(name) {
    for (const each of this.elements) {
      const found = each.name === name ? each : each.first(name);
      if (found) return found;
    }
    return null;
  }
  get text() { return this.content.map((each) => (each instanceof Element ? each.text : each)).join(""); }
  /** An attribute with or without a prefix. */
  get(name) { return this.attributes[name] ?? Object.entries(this.attributes).find(([key]) => key.endsWith(`:${name}`))?.[1] ?? null; }
  /** An attribute that carries a prefix, such as r:id beside a plain id. */
  reference(name = "id") { return this.attributes[`r:${name}`] ?? Object.entries(this.attributes).find(([key]) => key !== name && key.endsWith(`:${name}`))?.[1] ?? null; }
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([^\s/>]+)([^>]*?)(\/?)>/g;
/** `local` drops the prefixes of element names, which vary in spreadsheets. */
export function parseXml(xml, { local = false } = {}) {
  const root = new Element("#root"), open = [root], limit = MOST();
  let at = 0, count = 0;
  const text = (to) => { if (to > at && open.length > 1) open.at(-1).content.push(decodeXml(xml.slice(at, to))); };
  for (const token of xml.matchAll(TOKEN)) {
    const [whole, cdata, closing, name, attributes, single] = token;
    const between = xml.indexOf("<", at);
    if (between !== token.index) throw damaged();
    text(token.index);
    at = token.index + whole.length;
    if (cdata !== undefined) open.at(-1).content.push(cdata);
    if (!name) continue;
    const elementName = local ? name.slice(name.indexOf(":") + 1) : name;
    if (closing) {
      if (open.length <= 1 || open.pop().name !== elementName) throw damaged();
      continue;
    }
    // Downstream readers descend through this tree. Bound depth even for
    // short XML containing thousands of nested empty wrappers.
    if (open.length > 256) throw damaged();
    if (++count > limit) throw new UserError("Das Dokument ist zu umfangreich für die Vorschau.", 413);
    const element = new Element(elementName);
    for (const [, key, , double, quoted] of attributes.matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) element.attributes[key] = decodeXml(double ?? quoted);
    open.at(-1).content.push(element);
    if (!single) open.push(element);
  }
  if (open.length !== 1 || xml.indexOf("<", at) >= 0) throw damaged();
  return root;
}
