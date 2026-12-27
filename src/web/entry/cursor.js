// Where a place of the formatted text stands in its Markdown: the letter that
// was clicked, and text that was marked to be deleted or typed over. What is
// shown is followed letter by letter through the source, past everything there
// that never shows.
import { $, $$ } from "../core.js";

/** Stands for a reference or a footnote mark: what it shows is not what is written. */
const ATOM = "\ufffc", ATOMS = ".ref-inline, .unknown, .md-fn", WRITTEN = /!?\[\[[^\]\n]*\]\]|\[\^[^\]\s]+\]/g;
/** Link targets, task boxes, list numbers, the language of code, the name behind other words, the kind of a callout, the mark of a footnote. */
const UNSEEN = [/(?<=\])\([^)\n]*\)/g, /\[[ xX]\](?=[ \t])/g, /(?<=^[ \t>]*)\d+[.)](?=[ \t])/gm, /(?<=^[ \t>]*(?:```|~~~))[^\n]+/gm, /(?<=\[\[)[^\]\n|]*\|/g, /(?<=^[ \t>]*)\[![\w-]+\][+-]?|^\[\^[^\]\s]+\]:/gm];
const MARKS = ["**", "__", "~~", "==", "*", "_", "`"], TARGET = /\]\([^)\n]*\)/y;
/** The source with its unseen parts blanked out, so that places in it stay true. */
const visible = (source) => UNSEEN.reduce((seen, part) => seen.replace(part, (match) => "\0".repeat(match.length)), source);

/** The start of a line of the source, and the line of a place. */
export function startOf(source, line) {
  let at = 0;
  for (; line > 0; line--) { at = source.indexOf("\n", at) + 1; if (!at) return source.length; }
  return at;
}
export const lineOf = (source, at) => source.slice(0, at).split("\n").length - 1;

/** The next `c` that shows, from `at`: [start, end], or null. */
function next(seen, c, at) {
  if (c !== ATOM) { const from = seen.indexOf(c, at); return from < 0 ? null : [from, from + c.length]; }
  WRITTEN.lastIndex = at;
  const found = WRITTEN.exec(seen);
  return found && [found.index, WRITTEN.lastIndex];
}
const behind = (seen, shown, at = 0) => [...shown].reduce((from, c) => (/\S/.test(c) ? next(seen, c, from)?.[1] : null) ?? from, at);

/** The place in the source where line `line` has shown `before` and goes on with `after`. Without `before` it is the start of the line. */
export function placeOf(source, { line, before, after }) {
  const start = startOf(source, line), end = source.indexOf("\n", start), text = source.slice(start, end < 0 ? undefined : end);
  if (before === null) return start;
  // Code and lines without any formatting stand there as they are shown.
  if ((before + after).trim() && text.endsWith(before + after)) return start + text.length - after.length;
  const seen = visible(text), at = behind(seen, before), letter = /\S/u.exec(after)?.[0];
  // Behind a gap the cursor belongs to the word that follows, inside its emphasis.
  return start + (/(?:^|\s)$/.test(before) ? (letter && next(seen, letter, at)?.[0]) ?? text.length : at);
}

const letters = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");
/**
 * Where marked text stands in the source: [from, to], or null unless its letters and digits are found exactly.
 * `whole` says that a block is marked from its start to its end; its "## " or "- " then goes with it.
 */
export function locate(source, { line, before, selected, whole }) {
  const seen = visible(source), start = startOf(source, line), end = source.indexOf("\n", start);
  let to = behind(seen.slice(0, end < 0 ? undefined : end), before, start), from = null;
  for (const c of selected) {
    if (/\s/.test(c)) continue;
    const found = next(seen, c, to);
    if (!found) return null;
    from ??= found[0];
    to = found[1];
  }
  if (from === null || letters(seen.slice(from, to)) !== letters(selected)) return null;
  if (/^\s/.test(selected)) while (from > start && /[ \t]/.test(source[from - 1])) from--;
  if (/\s$/.test(selected)) while (/[ \t]/.test(source[to] ?? "")) to++;
  // Emphasis and links around exactly these words go with them.
  for (;;) {
    const mark = MARKS.find((each) => from >= each.length && source.startsWith(each, from - each.length) && source.startsWith(each, to));
    TARGET.lastIndex = to;
    const target = !mark && source[from - 1] === "[" && TARGET.exec(source)?.[0];
    if (!mark && !target) break;
    from -= mark?.length ?? 1;
    to += (mark ?? target).length;
  }
  return [whole && !before.trim() ? start : from, to];
}

// ── In the formatted text ───────────────────────────────────

/** What a part of a block shows, with one line for every line of the source and a rule between the cells of a table. */
function shown(from, fromAt, to, toAt) {
  const range = document.createRange();
  range.setStart(from, fromAt);
  range.setEnd(to, toAt);
  const part = range.cloneContents();
  $("th[scope=row]", part)?.remove();
  for (const el of $$("br", part)) el.replaceWith("\n");
  for (const el of $$(ATOMS, part)) el.replaceWith(ATOM);
  for (const el of $$("td, th", part)) if (el.previousElementSibling) el.prepend("| ");
  return part.textContent;
}
/** The line of the source behind a place of the text, and what that line shows before and after it. */
function around(root, node, offset) {
  const el = node.nodeType === 1 ? node : node.parentElement, found = el.closest("tr, [data-l]"), block = found && root.contains(found) ? found : root;
  const row = $(":scope > th[scope=row]", block), code = $(":scope > code", block);
  const first = row ? Number(row.textContent) - 1 : Number(block.closest("[data-l]")?.dataset.l ?? 0) + Number(!!code);
  const before = shown(block, 0, node, offset), all = shown(block, 0, block, block.childNodes.length) + (block.matches("tr") ? "|" : ""), above = before.split("\n");
  return { line: Math.max(0, first) + above.length - 1, before: above.at(-1), after: all.slice(before.length).split("\n")[0], block };
}
/** The letters on both sides of a place, as rectangles of the window. */
function besides(node, offset) {
  if (node.nodeType !== 3) return [];
  const range = document.createRange();
  return [offset - 1, offset].filter((at) => at >= 0 && at < node.length).flatMap((at) => { range.setStart(node, at); range.setEnd(node, at + 1); return [...range.getClientRects()]; });
}
const middle = ({ top, bottom }) => (top + bottom) / 2;

/** What was clicked in the text: { line, before, after } for placeOf(), and `y`, the middle of that line on the screen. Null outside of any text. */
export function placeAt(root, { clientX: x, clientY: y }) {
  const caret = document.caretPositionFromPoint?.(x, y), range = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer, offset = caret?.offset ?? range?.startOffset;
  if (!node || !root.contains(node) || (node === root && root.dataset.l === undefined && !root.matches("pre"))) return null;
  const { block, ...place } = around(root, node, offset), [near] = besides(node, offset).sort((a, b) => Math.abs(middle(a) - y) - Math.abs(middle(b) - y));
  // Far beside a heading the line itself is meant, and with it the level of the heading.
  if (near && /^H\d$/.test(block.tagName) && x > near.right + near.height) place.before = null;
  return { ...place, y: near ? middle(near) : y };
}

/** Text marked inside `root`, for locate() and placeOf(), or null. */
export function markedIn(root) {
  const selection = getSelection(), range = root && selection.rangeCount && !selection.isCollapsed && selection.getRangeAt(0);
  if (!range || !root.contains(range.commonAncestorContainer)) return null;
  const { startContainer: node, startOffset: offset, endContainer } = range, { block, ...place } = around(root, node, offset), selected = String(range), [first] = range.getClientRects();
  return { ...place, selected, whole: !block.contains(endContainer) || selected.trim() === block.textContent.trim(), y: middle(first ?? block.getBoundingClientRect()) };
}
/** Whether a key would change marked text: typing, deleting, cutting or pasting. */
export const changes = (e) => (e.ctrlKey || e.metaKey ? /^[xv]$/i.test(e.key) : !e.altKey && (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete"));
