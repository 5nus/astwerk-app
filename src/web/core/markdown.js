// Markdown as Astwerk shows it. Everything from the text is escaped; the only
// tags are the ones written here, so HTML inside an entry is shown and never
// runs. Links lead to web and mail addresses only. Every block carries its
// source line (data-l), so a click can put the cursor near the same place, and
// every task box its own (data-task).
//
// Notes from Obsidian look the way they are meant there: [[notes by name]],
// > [!note] callouts, ==highlights==, footnotes and the properties an import
// has kept. A %% remark %% stays visible but quiet; nothing is hidden silently.
import { FENCE, closesFence, insideFence, replaceCode } from "../../shared/markdown-fences.mjs";
import { Markup, esc, html, raw } from "./dom.js";
import { t } from "./i18n.js";

const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*))?$/, RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/, ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/, REMARK = /^\s*%%(.*?)(%%\s*)?$/;
const EMBED = /^ {0,3}!\[\[#([1-9]\d{0,15})(?:#([^[\]]+))?\]\]\s*$/, NAMED = /^ {0,3}!\[\[([^[\]|#^\n]{1,500})(?:#([^[\]|\n]*))?(?:\|([^[\]\n]*))?\]\]\s*$/;
const CALLOUT = /^\[!([\w-]{1,40})\][+-]?(?:\s+(.*))?$/, FOOTNOTE = /^\[\^([^\]\s]{1,60})\]:\s+(.*)$/;
const PROPERTIES = /^ {0,3}`{3,}yaml obsidian-eigenschaften\s*$/, DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** The address of a page in an attached PDF: its checksum and the page. */
export const PASSAGE = /^astwerk:pdf\/([a-f0-9]{64})#page=([1-9]\d{0,4})$/;

const blank = (line) => !line.text.trim();
const indent = (text) => text.match(/^\s*/)[0].replace(/\t/g, "    ").length;
const startsBlock = (text) => [FENCE, HEADING, RULE, QUOTE, ITEM].some((start) => start.test(text));
/** The index of the next line with text. */
const filled = (lines, k) => { while (k < lines.length && blank(lines[k])) k++; return k; };

/** A web or mail address that may be followed, or null. */
export function safeUrl(address) {
  let url = String(address ?? "").trim();
  if (/[\u0000-\u0020\u007f\u202a-\u202e\u2066-\u2069]/u.test(url)) return null;
  if (/^www\.[^\s]+\.[a-z]{2,}/i.test(url)) url = `https://${url}`;
  return /^(https?:\/\/|mailto:)/i.test(url) && URL.canParse(url) ? url : null;
}

/**
 * Markdown as markup. `tasks` lets task boxes be clicked. `lookup(id)` gives the entry behind [[#id]], `named(name)`
 * the id behind [[a name]]; without it such a link stays as written. `embed(id, section, width)` returns the markup
 * for a line that is only ![[#id]]. `headings`, a list, receives { level, text, line } of every top-level heading.
 * `webLinks`, a set, collects the web addresses that actually become links, excluding e.g. code samples.
 */
export function markdown(source, options = {}) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").replace(/\u0000/g, "\ufffd").split("\n").map((text, n) => ({ text, n }));
  const asWritten = html`<pre data-l="0">${source}</pre>`;
  // Imported text can be anything: nesting, very long lines and huge tables have limits.
  if (lines.length > 50_000 || lines.some(({ text }) => text.length > 8192)) return asWritten;
  const notes = footnotes(lines), context = { ...options, notes, cells: 50_000 };
  try {
    const body = blocks(lines, context);
    return notes.size ? html`${raw(body)}<ol class="md-notes">${[...notes.values()].map(({ text, n }) => html`<li data-l="${n}">${inline(text, context)}</li>`)}</ol>` : raw(body);
  } catch (error) {
    if (error instanceof RangeError) return asWritten;
    throw error;
  }
}

/** Takes the footnotes out of the text: name → { text, n, number } in the order they stand there. */
function footnotes(lines) {
  const notes = new Map();
  const fenced = insideFence();
  for (const line of lines) {
    const [, name, text] = (!fenced(line.text) && line.text.match(FOOTNOTE)) || [];
    if (!name || notes.has(name)) continue;
    notes.set(name, { text, n: line.n, number: notes.size + 1 });
    line.text = "";
  }
  return notes;
}

// ── Blocks ──────────────────────────────────────────────────
// Each kind of block looks at line k and answers [markup, next line], or nothing if it does not start there.

function blocks(lines, context, depth = 0) {
  if (depth > 32) throw new RangeError("Markdown nesting limit");
  let out = "";
  for (let k = filled(lines, 0); k < lines.length; k = filled(lines, k)) {
    for (const block of BLOCKS) {
      const found = block(lines, k, context, depth);
      if (!found) continue;
      out += found[0];
      k = found[1];
      break;
    }
  }
  return out;
}

/** Obsidian's properties as names and values, or null if they are not that simple. */
function properties(code) {
  const rows = [], value = (parts) => parts.map((part) => part.trim().replace(/^\[(.*)\]$/, "$1").replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean).join(", ");
  for (const line of code) {
    const [, name, first = ""] = line.match(/^([^\s:#-][^:]*):(?:\s+(.*))?$/) ?? [];
    if (name) rows.push([name.trim(), [first]]);
    else if (line.trim() && !rows.length) return null;
    else if (line.trim()) rows.at(-1)[1].push(line.trim().replace(/^- /, ""));
  }
  return rows.map(([name, parts]) => [name, value(parts)]).filter(([, text]) => text);
}
function code(lines, k, context) {
  const { text, n } = lines[k], fence = text.match(FENCE)?.[1];
  if (!fence) return null;
  let end = k + 1;
  while (end < lines.length && !closesFence(lines[end].text, fence)) end++;
  const inside = lines.slice(k + 1, end).map((line) => line.text), rows = PROPERTIES.test(text) && properties(inside);
  return [rows ? html`<dl class="md-props" data-l="${n}">${rows.map(([name, value]) => html`<div><dt>${name}</dt><dd>${inline(value, context)}</dd></div>`)}</dl>`
    : html`<pre data-l="${n}"><code>${inside.join("\n")}</code></pre>`, end + 1];
}

function heading(lines, k, context, depth) {
  const { text, n } = lines[k], [, marks, title = ""] = (!RULE.test(text) && text.match(HEADING)) || [];
  if (!marks) return null;
  const words = inline(title.trimEnd().replace(/[ \t]#+$/, "").trimEnd(), context);
  if (!depth) context.headings?.push({ level: marks.length, text: textOf(words), line: n });
  return [html`<h${raw(marks.length)} data-l="${n}">${words}</h${raw(marks.length)}>`, k + 1];
}
const rule = (lines, k) => RULE.test(lines[k].text) && [html`<hr data-l="${lines[k].n}">`, k + 1];

function quote(lines, k, context, depth) {
  if (!QUOTE.test(lines[k].text)) return null;
  const { n } = lines[k], inside = [];
  for (; k < lines.length && !blank(lines[k]); k++) inside.push({ n: lines[k].n, text: lines[k].text.match(QUOTE)?.[1] ?? lines[k].text });
  const [, kind, title] = inside[0].text.match(CALLOUT) ?? [], content = raw(blocks(kind ? inside.slice(1) : inside, context, depth + 1));
  return [kind ? html`<blockquote class="callout" data-callout="${kind.toLowerCase()}" data-l="${n}"><p class="callout-title" data-l="${n}">${inline(title || kind[0].toUpperCase() + kind.slice(1), context)}</p>${content}</blockquote>`
    : html`<blockquote data-l="${n}">${content}</blockquote>`, k];
}

/** A remark over one or several lines; one that is never closed is ordinary text. */
function remark(lines, k, context) {
  const open = lines[k].text.match(REMARK);
  if (!open) return null;
  const end = open[2] ? k : lines.findIndex((line, at) => at > k && line.text.includes("%%"));
  if (end < 0) return null;
  const text = lines.slice(k, end + 1).map((line) => line.text.replaceAll("%%", "").trim()).filter(Boolean);
  return [html`<p class="md-remark" data-l="${lines[k].n}">${broken(text, context)}</p>`, end + 1];
}
const broken = (texts, context) => raw(texts.map((text) => inline(text, context)).join("<br>"));

/** A list and everything nested in it: what stands deeper than the first mark belongs to the item above. */
function list(lines, k, context, depth) {
  const { text, n } = lines[k], first = text.match(ITEM);
  if (!first) return null;
  const base = indent(first[1]), ordered = /\d/.test(first[2]), items = [];
  const sibling = (line) => { const mark = line?.text.match(ITEM); return mark && indent(mark[1]) === base && /\d/.test(mark[2]) === ordered ? mark : null; };
  // A blank line between two items keeps them in one list.
  for (let next = k, mark = first; mark; next = filled(lines, k), mark = sibling(lines[next])) {
    const content = base + mark[2].length + 1, body = [{ text: mark[3], n: lines[next].n }];
    for (k = next + 1; k < lines.length; k++) {
      const line = lines[k], inside = indent(line.text) >= Math.min(content, base + 2);
      if (blank(line)) {
        const after = filled(lines, k);
        if (after === lines.length || indent(lines[after].text) < content) break;
        body.push(...lines.slice(k, after));
        k = after - 1;
      } else if (!inside && startsBlock(line.text)) break;
      else body.push({ n: line.n, text: inside ? line.text.replace(/^\s+/, (gap) => gap.slice(content)) : line.text.trim() });
    }
    items.push(body);
  }
  const tag = raw(ordered ? "ol" : "ul"), from = ordered && parseInt(first[2], 10) !== 1 && html` start="${parseInt(first[2], 10)}"`;
  return [html`<${tag} data-l="${n}"${from}>${items.map((body) => listItem(body, context, depth))}</${tag}>`, k];
}
function listItem([first, ...rest], context, depth) {
  const [, box, text = first.text] = first.text.match(/^\[([ xX])\]\s+(.*)$/) ?? [], { n } = first;
  // What follows the first line stays its text until a block starts.
  const split = rest.findIndex((line) => blank(line) || startsBlock(line.text)), end = split < 0 ? rest.length : split;
  const content = html`${broken([text, ...rest.slice(0, end).map((line) => line.text)].map((line) => line.trim()), context)}${raw(blocks(rest.slice(end), context, depth + 1))}`;
  if (!box) return html`<li data-l="${n}">${content}</li>`;
  const done = box !== " ";
  return html`<li class="task${done && " done"}" data-l="${n}"><input type="checkbox" data-task="${n}"${done && " checked"}${!context.tasks && " disabled"} aria-label="${t("Done")}"> <span>${content}</span></li>`;
}

const cellsOf = (row) => row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
function table(lines, k, context) {
  const { text, n } = lines[k], divider = lines[k + 1]?.text ?? "";
  if (!text.includes("|") || !divider.includes("|") || !DIVIDER.test(divider)) return null;
  const head = cellsOf(text), align = cellsOf(divider).map((mark) => (/^:.*:$/.test(mark) ? "center" : mark.endsWith(":") ? "right" : mark.startsWith(":") ? "left" : ""));
  const row = (tag, cells) => {
    context.cells -= head.length;
    if (context.cells < 0) throw new RangeError("Markdown table limit");
    return head.map((_, at) => html`<${raw(tag)}${align[at] && html` style="text-align:${align[at]}"`}>${inline(cells[at] ?? "", context)}</${raw(tag)}>`);
  };
  const top = row("th", head), rows = [];
  for (k += 2; k < lines.length && !blank(lines[k]) && lines[k].text.includes("|"); k++) rows.push(html`<tr data-l="${lines[k].n}">${row("td", cellsOf(lines[k].text))}</tr>`);
  return [html`<div class="md-table" data-l="${n}"><table><thead><tr>${top}</tr></thead>${rows.length > 0 && html`<tbody>${rows}</tbody>`}</table></div>`, k];
}

/** The entry a line shows in full. Only at the top level, never inside a list or a quote. */
function embedded(lines, k, { embed, named }, depth) {
  if (!embed || depth) return null;
  const [, number, part] = lines[k].text.match(EMBED) ?? [], [, name, section, width] = (named && !number && lines[k].text.match(NAMED)) || [];
  const id = number ? Number(number) : name && named(name.trim());
  const shown = id && (number ? embed(id, part?.trim() || null) : embed(id, section?.trim() || null, parseInt(width, 10) || null));
  return shown ? [shown, k + 1] : null;
}
function paragraph(lines, k, context) {
  const { n } = lines[k], texts = [lines[k].text.trim()];
  const ends = ({ text }) => startsBlock(text) || (context.embed && (EMBED.test(text) || (context.named && NAMED.test(text))));
  for (k++; k < lines.length && !blank(lines[k]) && !ends(lines[k]); k++) texts.push(lines[k].text.trim());
  return [html`<p data-l="${n}">${broken(texts, context)}</p>`, k];
}
const BLOCKS = [code, heading, rule, quote, remark, list, table, embedded, paragraph];

// ── Text ────────────────────────────────────────────────────

const follow = (id, section, words) => html`<button type="button" class="ref-inline" data-act="follow" data-id="${id}"${section && html` data-section="${section}"`}>${words}</button>`;

// All opening brackets before the first ] have the same possible destination.
// Check it once, even if a pasted line contains thousands of unmatched brackets.
function replaceLinks(text, render) {
  const destination = /\(\s*(?!\s)<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+"[^"]*")?\s*\)/y;
  let out = "", start = 0, from = 0;
  while (from < text.length) {
    const open = text.indexOf("[", from);
    if (open < 0) break;
    const close = text.indexOf("]", open + 1);
    if (close < 0) break;
    from = close + 1;
    destination.lastIndex = from;
    const found = destination.exec(text);
    if (!found) continue;
    const image = open > start && text[open - 1] === "!";
    out += text.slice(start, image ? open - 1 : open) + render(image, text.slice(open + 1, close), found[1]);
    from = start = destination.lastIndex;
  }
  return out + text.slice(start);
}

/**
 * The formatting inside a line. Code, escaped signs and links are set aside as numbered places first, so that
 * emphasis never reaches into them; what is left is escaped before any tag is added.
 */
export function inline(text, { lookup, named, notes, webLinks } = {}) {
  const kept = [], signs = new Map();
  const link = (url, words) => {
    if (webLinks && /^https?:/i.test(url)) webLinks.add(url);
    return html`<a href="${url}" target="_blank" rel="noopener noreferrer">${words}</a>`;
  };
  const keep = (markup) => `\u0000${kept.push(markup instanceof Markup ? markup : esc(markup)) - 1}\u0000`;
  const address = (written) => { const url = safeUrl(written); return keep(url ? link(url, written) : written); };
  let line = replaceCode(String(text ?? ""), inside => keep(html`<code>${inside.trim() || inside}</code>`))
    .replace(/\\([\\`*_{}[\]()#+\-.!|~>=%])/g, (_, sign) => { const place = keep(sign); signs.set(place, sign); return place; })
    .replace(/\[\^([^\]\s\u0000]{1,60})\]/g, (written, name) => {
      const note = notes?.get(name);
      return note ? keep(html`<sup class="md-fn" title="${note.text}">${note.number}</sup>`) : written;
    });
  line = replaceLinks(line, (image, label, href) => {
    const target = href.replace(/\u0000\d+\u0000/g, (place) => signs.get(place) ?? place), [, sha, page] = (!image && PASSAGE.exec(target)) || [];
    if (sha) return keep(html`<button type="button" class="md-passage" data-act="passage" data-sha="${sha}" data-page="${page}">${emphasis(label)}</button>`);
    const url = safeUrl(target), words = label || (image ? t("Image") : url ?? "");
    return keep(url ? link(url, emphasis(words)) : emphasis(words));
  })
    .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (_, url) => address(url))
    .replace(/\b(?:https?:\/\/|www\.)[^\s<>\u0000]*[^\s<>\u0000.,:;"'!?)\]]/gi, address);
  if (lookup) line = line.replace(/!?\[\[#([1-9]\d{0,15})(?:#([^[\]\u0000]+))?\]\]/g, (_, id, part) => {
    const entry = lookup(Number(id)), section = part?.trim();
    return keep(entry ? follow(id, section, section ? `${entry.title} › ${section}` : entry.title) : html`<span class="unknown">${t("#{id} (not available)", { id })}</span>`);
  });
  // [[Name]], [[Folder/Name#Section|shown]]: found by its name, or at least shown without its brackets.
  if (named) line = line.replace(/(!?)\[\[([^[\]|#^\u0000\n]{0,500})(?:([#^])([^[\]|\u0000\n]*))?(?:\|([^[\]\u0000\n]*))?\]\]/g, (written, image, path, mark, rest, alias = "") => {
    const name = path.trim(), section = mark === "#" ? rest.trim() : "", id = name && named(name);
    // Behind an image the last part is its width, not a name.
    const words = (image && /^\d+(x\d+)?$/.test(alias.trim()) ? "" : alias.trim()) || [name.split("/").at(-1).replace(/\.md$/i, ""), section].filter(Boolean).join(" › ");
    if (!words) return written;
    return keep(id ? follow(id, section, words) : name ? html`<span class="unknown" title="${t("No entry with this name in the project")}">${words}</span>` : words);
  });
  // A label can hold places of its own. The full stop behind a reference stays on its line.
  const restore = (markup) => String(markup).replace(/\u0000(\d+)\u0000/g, (_, place) => restore(kept[place]));
  return raw(restore(emphasis(line)).replace(/<button (?:(?!<button ).)*?<\/button>[.,;:!?)\]…“”’»]+/g, '<span class="nb">$&</span>'));
}

const emphasis = (text) => raw(esc(text)
  .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
  .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, "$1<strong>$2</strong>")
  .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
  .replace(/(?<![=\w])==(?=[^\s=])([^=]*?[^\s=])==(?![=\w])/g, "<mark>$1</mark>")
  .replace(/%%([^%]+)%%/g, (_, words) => `<span class="md-remark">${words.trim()}</span>`)
  .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>")
  .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>"));

/** Checks or clears the task box in source line `n`; returns the new text, or null if that line has none. */
export function toggleTask(source, n, done) {
  const parts = String(source ?? "").split(/(\r\n?|\n)/), line = parts[n * 2];
  if (!/\[[ xX]\]/.test(line ?? "")) return null;
  parts[n * 2] = line.replace(/^(\s*(?:>\s*)*(?:[-*+]|\d{1,9}[.)])\s+)\[[ xX]\]/, `$1[${done ? "x" : " "}]`);
  return parts.join("");
}

// ── Outline ─────────────────────────────────────────────────

const SIGNS = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
const textOf = (markup) => markup.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#39);/g, (sign) => SIGNS[sign]).replace(/\s+/g, " ").trim();

/** The headings of a text as it is shown, without those inside quotes, lists and code: [{ level, text, line }]. */
export function headingsOf(source) {
  const headings = [];
  markdown(source, { headings });
  return headings.filter(({ text }) => text);
}
/** A heading belongs under the nearest one before it with a smaller level. */
export function outlineTree(headings) {
  const above = [{ level: 0, children: [] }];
  for (const each of headings) {
    const heading = { ...each, children: [] };
    while (above.length > 1 && above.at(-1).level >= heading.level) above.pop();
    above.at(-1).children.push(heading);
    above.push(heading);
  }
  return above[0].children;
}
/** Whether a text is long and structured enough for an outline to help. */
export const worthOutline = (headings, length) => headings.length >= 3 && length >= 1200;
