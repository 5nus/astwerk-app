// Sorts incoming text by rules alone: no model, no network. Connected AI
// applications classify better themselves and name kind and parent.
import { prefix } from "./values.mjs";
import { FENCE, insideFence } from "../shared/markdown-fences.mjs";
import { hasStatus } from "../shared/vocabulary.mjs";

// What a line may begin with to state its kind. `only` words count at the start of a title, not as a "Label:" to split at.
const LABELS = {
  decision: { words: ["entscheidung", "beschluss", "decision"], only: ["beschlossen", "entschieden", "decided"] },
  question: { words: ["offene frage", "frage", "question"], only: ["unklar", "open question"] },
  task: { words: ["todo", "to-do", "aufgabe", "task"], only: ["next step"], split: ["nächster schritt"] },
  finding: { words: ["erkenntnis", "ergebnis", "fazit", "finding", "insight"], only: ["befund", "learning", "beobachtung"] },
  source: { words: ["quelle", "source"], only: ["referenz", "reference", "paper", "artikel", "article"] },
  note: { words: [], only: ["notiz", "note"] },
};
const every = (pick) => Object.values(LABELS).flatMap(pick).join("|");
const KIND_AT_START = Object.entries(LABELS).map(([kind, { words, only, split = [] }]) => [kind, new RegExp(`^(${[...words, ...only, ...split].join("|")})\\b`, "i")]);
const LABEL = new RegExp(`^(${every(({ words }) => words)}|notiz|note)\\s*:\\s*(?=\\S)`, "i");
const LABELLED_LINE = new RegExp(`^\\s*(?:[-*]\\s+)?\\**(${every(({ words, split = [] }) => [...words, ...split])})\\**\\s*:\\s*\\**\\s*(.+)$`, "i");
const URL = /https?:\/\/[^\s<>()"']+/;
const CHECKBOX = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/;
const HEADING = /^(#{1,6})[ \t]+(.*)$/;
const headingText = (line) => line.trimEnd().replace(/[ \t]#+$/, "").trimEnd();
const BOLD_LINE = /^\s*(?:\d+[.)]\s+)?\*\*(.+?)\*\*:?\s*$/;
const POINT = /^(?:[-*•]|\d+[.)])\s+(.+)$/;

export function guessKind(title, body = "") {
  const start = title.trim();
  const stated = KIND_AT_START.find(([, pattern]) => pattern.test(start));
  if (stated) return stated[0];
  if (start.endsWith("?")) return "question";
  if (/^\[[ xX]\]/.test(start)) return "task";
  if (URL.test(start) || /^\s*(https?:\/\/\S+|doi:\S+|10\.\d{4,}\/\S+)\s*$/i.test(body)) return "source";
  for (const line of [start, body]) {
    if (/\bwe (have )?decided\b/i.test(line)) return "decision";
    if (/\bentschieden\b/i.test(line) && line.split(/\r?\n/).some((part) => {
      const match = /\bwir (haben|werden)\b/i.exec(part);
      return match && /\bentschieden\b/i.test(part.slice(match.index));
    })) return "decision";
  }
  return body.length > 1500 && /^#{1,3}\s/m.test(body) ? "document" : "note";
}

/** Without a leading "Frage:" that only stated the kind. */
export const stripLabel = (text) => text.replace(LABEL, "");

const cleanTitle = (text) => {
  const title = stripLabel(text.replace(/^\s*(?:[-*]\s+)?(?:\[[ xX]\]\s*)?/, "").replace(/^(\*\*|__|`)(.+)\1$/, "$2").trim());
  if (title.length <= 90) return { title: title || "Ohne Titel" };
  const short = prefix(title, 90).replace(/\s+\S*$/, "");
  return { title: `${short} …`, original: text };
};

function entryOf(line, body = "", kind = guessKind(line, body)) {
  const url = kind === "source" ? (URL.exec(line) ?? URL.exec(body))?.[0] ?? null : null;
  const { title, original } = cleanTitle(line);
  return { title, body: [original, body].filter(Boolean).join("\n").trim(), kind, status: hasStatus(kind) ? "open" : null, url, children: [] };
}

/**
 * Splits pasted text into a small tree. Headings become entries, checkboxes
 * tasks and "Entscheidung: …" an entry of that kind; everything else is the
 * text of the entry it stands under.
 */
export function splitCapture(text) {
  const roots = [], headings = new Set();
  const fenced = insideFence();
  let section = null, loose = [];
  const flush = () => {
    const body = loose.join("\n").trim();
    loose = [];
    if (!body) return;
    if (section) { section.body = `${section.body}\n${body}`.trim(); return; }
    const [first, ...rest] = body.split("\n");
    const entry = entryOf(first, rest.join("\n"));
    if (FENCE.test(first)) entry.body = body;
    roots.push(entry);
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fenced(line)) { loose.push(line); continue; }
    const heading = HEADING.exec(line), checkbox = CHECKBOX.exec(line), labelled = LABELLED_LINE.exec(line);
    if (!heading && !checkbox && !labelled) { loose.push(line); continue; }
    flush();
    if (heading) {
      section = entryOf(headingText(heading[2]));
      headings.add(section);
      roots.push(section);
      continue;
    }
    const entry = checkbox ? entryOf(checkbox[2], "", "task") : entryOf(`${labelled[1]}: ${labelled[2]}`);
    if (checkbox && checkbox[1] !== " ") entry.status = "done";
    (section?.children ?? roots).push(entry);
  }
  flush();
  for (const entry of headings) if (entry.children.length) Object.assign(entry, { kind: "topic", status: null });
  return roots;
}

const plainHeading = (text) => cleanTitle(text.replace(/:$/, ""));

/** The entries of one section of an answer. A plain list is a list of things; anything written in sentences stays one text. */
function sectionEntries(lines) {
  const body = lines.join("\n").trim();
  if (!body) return [];
  const rows = body.split("\n").filter((row) => row.trim());
  if (rows.some((row) => [CHECKBOX, LABELLED_LINE, HEADING, FENCE].some((mark) => mark.test(row)))) return splitCapture(body);
  const points = rows.map((row) => POINT.exec(row)?.[1]);
  if (points.length > 1 && points.length <= 12 && points.every(Boolean))
    return points.map((point) => entryOf(point));
  const sentence = /^.+?[.!?](?=\s|$)/.exec(rows[0])?.[0] ?? rows[0];
  const entry = entryOf(sentence.replace(POINT, "$1"), "", guessKind(sentence.replace(POINT, "$1"), body));
  const said = rows.length === 1 && rows[0] === sentence && !entry.body;
  return [{ ...entry, title: entry.title.replace(/[.:]$/, ""), body: said ? "" : body }];
}

/**
 * An answer copied from a chat as a project: the heading above everything names
 * it (empty if there is none), its sections are the branches, and what each one
 * says stays complete below it. Returns { name, intro, branches: [{ title, entries }] }.
 */
export function splitAnswer(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const fenced = insideFence(), literal = lines.map(fenced);
  let marks = lines.map((line, i) => {
    const heading = literal[i] ? null : HEADING.exec(line);
    return heading && { level: heading[1].length, ...plainHeading(headingText(heading[2])) };
  });
  // Some answers set their sections in bold instead.
  if (!marks.some(Boolean)) marks = lines.map((line, i) => {
    const bold = literal[i] ? null : BOLD_LINE.exec(line);
    return bold && { level: 1, ...plainHeading(bold[1]) };
  });
  const found = marks.filter(Boolean), levels = found.map((mark) => mark.level);
  const lowest = list => list.reduce((min, value) => Math.min(min, value), Infinity), top = lowest(levels);
  const titled = found.length > 1 && levels.indexOf(top) === 0 && levels.lastIndexOf(top) === 0;
  const level = titled ? lowest(levels.slice(1)) : top;
  const intro = [], sections = [];
  lines.forEach((line, index) => {
    const mark = marks[index];
    if (titled && mark === found[0]) {
      if (mark.original) intro.push(line);
      return;
    }
    if (mark?.level === level) sections.push({ title: mark.title, lines: mark.original ? [line] : [] });
    else (sections.at(-1)?.lines ?? intro).push(line);
  });
  const opening = sectionEntries(intro);
  const name = titled ? found[0].title : sections.length ? "" : opening[0]?.title ?? "";
  return { name: name.replace(/[.:!]+$/, ""), intro: opening, branches: sections.map(({ title, lines: own }) => ({ title, entries: sectionEntries(own) })) };
}

const STOP = new Set(`aber alle als also am an auch auf aus bei bin bis da damit dann das dass dem den der des die dies diese dieser doch dort du durch
ein eine einem einen einer es für hat hier ich ihr im in ist ja kann kein mit muss nach nicht noch nur oder ohne sein sich sie sind so über um und uns von vor war was weil wenn werden wie wir wird zu zum zur
the and for with that this from are was were will have has not but you your can into about been more than also which what when how`.split(/\s+/));
const KIND_WORDS = {
  decision: "entscheidungen decision", question: "offene fragen question", task: "aufgaben umsetzung tasks implementation",
  finding: "erkenntnisse findings", source: "quellen recherche sources research", document: "dokumente recherche documents research",
};
const wordsOf = (text) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
/** Words meet by their first six letters. */
const stemOf = (word) => word.toLowerCase().slice(0, 6);
const stems = (text) => new Set(wordsOf(text.toLowerCase()).filter((word) => word.length > 2 && !STOP.has(word)).map(stemOf));

/** The words an entry shares with a topic: the reason shown with a suggestion. */
export function sharedWords(item, topic, limit = 4) {
  const theirs = stems(topic.text), shared = new Map();
  for (const word of wordsOf(`${item.title} ${item.body ?? ""}`)) {
    if (shared.size < limit && stems(word).size && theirs.has(stemOf(word)) && !shared.has(stemOf(word))) shared.set(stemOf(word), word);
  }
  return [...shared.values()];
}

/** The topic an entry most likely belongs to: { id, score } or null. `topics`: [{ id, titleText, text }]. */
export function suggestParent(item, topics) {
  const words = stems(`${item.title} ${item.body ?? ""} ${KIND_WORDS[item.kind] ?? ""}`);
  if (!words.size) return null;
  let best = null;
  for (const topic of topics) {
    const title = stems(topic.titleText), all = stems(topic.text);
    let score = 0;
    for (const word of words) score += title.has(word) ? 2 : all.has(word) ? 1 : 0;
    score /= Math.sqrt(words.size * Math.max(all.size, 1));
    if (score > 0.12 && score > (best?.score ?? 0)) best = { id: topic.id, score: Math.round(score * 100) / 100 };
  }
  return best;
}
