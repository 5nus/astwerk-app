// The last section of a composed document: when it was made and from which entries.
const HEADING = /^ {0,3}#{1,6}\s+(?:Grundlage|Source entries)\s*#*\s*$/;
const ENTRY = /^\s*[-*+]\s+\[{0,2}#(\d{1,15})\]{0,2}[\s:–-]*(.*)$/;
const STAMP = /^\s*(?:Stand|As of):?\s+(\d{4}-\d\d-\d\dT[\d:.]+Z)(?:,\s*([\p{L} ]+))?\s*$/u;
const linesOf = (body) => body.replace(/\r\n?/g, "\n").split("\n");
export const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
/** Whether something is newer than a text. What changed in the same second was still read for it. */
export const newer = (time, at) => Date.parse(time) > Date.parse(at) + 999;

/** Calls `each(line, number)` for every line outside of fenced code. */
export function outsideCode(lines, each) {
  let fence = null;
  lines.forEach((line, number) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && !marker) each(line, number);
    else if (!fence) fence = marker;
    else if (marker?.startsWith(fence)) fence = null;
  });
}

/** { line, at, form, entries: [{ id, title }] }, also when a chat app wrote it a little differently; null when there is none. */
export function readBasis(body) {
  const lines = linesOf(String(body ?? "")), entries = [];
  let line = -1, at = null, form = null;
  outsideCode(lines, (text, number) => { if (HEADING.test(text)) line = number; });
  if (line < 0) return null;
  for (const text of lines.slice(line + 1).filter((each) => each.trim())) {
    const [, id, title] = ENTRY.exec(text) ?? [];
    if (id) { entries.push({ id: Number(id), title: title.trim() }); continue; }
    const [, stamp, name] = STAMP.exec(text) ?? [];
    // Anything else here was written by someone; then the section is theirs to read, not ours to hide.
    if (!stamp || at || entries.length) return null;
    if (!Number.isNaN(Date.parse(stamp))) at = stamp;
    form = name ?? null;
  }
  return entries.length ? { line, at, form, entries } : null;
}
export function withoutBasis(body) {
  const basis = readBasis(body);
  return basis ? linesOf(body).slice(0, basis.line).join("\n").trimEnd() : body;
}
/**
 * The named entries as they are now: { i, changed } or { id, title, missing }. `item(id)` finds one among `items`.
 * After an import the numbers belong to other entries; then the title decides.
 */
export const basisNow = (basis, { item, items, since = basis.at }) => basis.entries.map(({ id, title }) => {
  const named = (entry) => oneLine(entry.title) === title, known = item(id), same = title && !(known && named(known)) ? items.filter(named) : [];
  const i = same.length === 1 ? same[0] : known;
  return i ? { i, changed: !!since && newer(i.updated, since) } : { id, title, missing: true };
});
