// A Markdown document as slides (present.js). A line of nothing but --- parts two
// slides; a text without such lines is parted at its larger headings. What follows
// a line "Notizen:" is for the person speaking. No DOM here.
import { outsideCode, withoutBasis } from "../../shared/basis.mjs";

const RULE = /^ {0,3}-{3,}\s*$/, HEADING = /^ {0,3}#{1,2}\s+\S/, OPENING = /^ {0,3}#{1,3}\s+\S/;
const NOTES = /^\s*([*_]{0,2})(?:Sprecher)?(?:notizen|notes)(?::\1|\1:)\s*(.*)$/i;

/** The lines of a text, each with whether it lies outside of fenced code. */
function read(body) {
  const lines = withoutBasis(body).replace(/\r\n?/g, "\n").split("\n"), plain = new Set();
  outsideCode(lines, (_, at) => plain.add(at));
  return lines.map((text, at) => ({ text, plain: plain.has(at) }));
}
const is = (pattern) => ({ text, plain }) => plain && pattern.test(text);
const joined = (lines) => lines.map(({ text }) => text).join("\n").trim();

/** Parts lines wherever one matches. A rule goes, a heading (`keep`) opens the next part. */
const part = (lines, pattern, keep = false) => lines.reduce((parts, line) => {
  const cut = is(pattern)(line);
  if (cut) parts.push([]);
  if (!cut || keep) parts.at(-1).push(line);
  return parts;
}, [[]]);

/** Whether somebody wrote this text as slides: parted by hand, and most parts open with a heading. */
export function isDeck(body) {
  const openings = part(read(body), RULE).map((lines) => lines.find(({ text }) => text.trim())).filter(Boolean);
  return openings.length > 2 && openings.filter(is(OPENING)).length > openings.length / 2;
}

/** [{ text, notes, cover, title }]: the first slide names the document with `title`, unless the text opens with it. */
export function slidesOf(title, body) {
  const lines = read(body), byHand = lines.some(is(RULE));
  const slides = (byHand ? part(lines, RULE) : part(lines, HEADING, true)).map((group) => {
    const at = group.findIndex(is(NOTES)), end = at < 0 ? group.length : at;
    return { text: joined(group.slice(0, end)), notes: joined(group.slice(end).map((line, k) => (k ? line : { text: NOTES.exec(line.text)[2] }))), cover: false };
  }).filter(({ text, notes }) => text || notes);
  const own = /^#{1,2}\s+(.+?)\s*#*(?:\n|$)/.exec(slides[0]?.text)?.[1];
  if (own === title.trim()) slides[0].cover = true;
  else slides.unshift({ title, text: "", notes: "", cover: true });
  return slides;
}
