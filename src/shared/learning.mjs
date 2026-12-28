// Questions, choices and exercises a text contains, and when each comes back.
import { outsideCode, withoutBasis } from "./basis.mjs";

export const GRADES = ["again", "hard", "good", "easy"];
const DAY = 86_400_000, LONGEST = 365;

/** Identifies a question by its words. Stored progress refers to it: the result must never change. */
export function markOf(question) {
  let a = 0x811c9dc5, b = 0x1000193;
  for (const letter of String(question ?? "").replace(/\s+/g, " ").trim().toLocaleLowerCase("de")) {
    const code = letter.codePointAt(0);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 13);
  }
  return [a, b].map((part) => (part >>> 0).toString(36)).join("");
}

const HEADING = /^ {0,3}(#{1,6})\s+(.+)$/;
// Trim optional closing markers separately so whitespace inside a heading
// cannot be partitioned repeatedly between overlapping groups.
function headingText(text) {
  const title = text.trimEnd();
  let end = title.length;
  while (end && title[end - 1] === "#") end--;
  return title.slice(0, end).trimEnd();
}
const PROMPT = /^(Frage|Übung|Aufgabe|Question|Exercise|Task)\s*(?:\d+\s*)?:\s*(.+)$/i;
const ANSWER = /^\s*[*_]{0,2}(?:Lösung|Antwort|Solution|Answer):[*_]{0,2}\s*(.*)$/i;
const BOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
function pairIn(line) {
  const full = line.trimStart(), plain = full.replace(/^(?:[-*+]|\d{1,3}[.)])\s+/, "");
  // A list marker is optional. Try reading it as part of the question only
  // if the list item itself has no answer (for example "+ :: plus").
  for (const text of full === plain ? [full] : [plain, full]) {
    const at = text.search(/\s::\s/);
    if (at < 0) continue;
    const front = text.slice(0, at).trimEnd(), back = text.slice(at + 4).trimStart();
    if (back) return front.length <= 300 ? { front, back } : null;
  }
  return null;
}
const joined = (lines) => lines.join("\n").trim();

/** The card below a heading "Frage:" or "Übung:"; null for a question without an answer. */
function sectionCard({ exercise, front, lines, line }) {
  let at = -1;
  outsideCode(lines, (text, number) => { if (at < 0 && ANSWER.test(text)) at = number; });
  const asked = at < 0 ? lines : lines.slice(0, at), answer = at < 0 ? "" : joined([ANSWER.exec(lines[at])[1], ...lines.slice(at + 1)]);
  if (exercise) return { type: "exercise", front, task: joined(asked), back: answer, line };
  const options = asked.map((text) => BOX.exec(text)).filter(Boolean).map(([, box, text]) => ({ text, right: box !== " " }));
  if (options.length > 1 && options.some(({ right }) => right)) return { type: "choice", front, options, back: answer || joined(asked.filter((text) => !BOX.test(text))), line };
  const back = [joined(asked), answer].filter(Boolean).join("\n\n");
  return back ? { type: "card", front, back, line } : null;
}

/** { cards, rest }: `rest` is the text without them, empty when only headings remain. */
export function cardsIn(body) {
  const lines = withoutBasis(String(body ?? "")).replace(/\r\n?/g, "\n").split("\n"), plain = new Set(), cards = [], rest = [];
  outsideCode(lines, (_text, number) => plain.add(number));
  let section = null;
  const close = () => {
    if (!section) return;
    const card = sectionCard(section);
    if (card) cards.push(card);
    else {
      rest.push(section.heading);
      for (const text of section.lines) rest.push(text);
    }
    section = null;
  };
  lines.forEach((text, line) => {
    const heading = plain.has(line) ? HEADING.exec(text) : null;
    if (heading) {
      if (section && heading[1].length <= section.level) close();
      const prompt = PROMPT.exec(headingText(heading[2]));
      if (prompt && !section) { section = { level: heading[1].length, exercise: !/^(frage|question)$/i.test(prompt[1]), front: prompt[2], heading: text, lines: [], line }; return; }
    }
    if (section) { section.lines.push(text); return; }
    const pair = !heading && plain.has(line) && !text.includes("|") ? pairIn(text) : null;
    if (pair) cards.push({ type: "card", ...pair, line });
    else rest.push(text);
  });
  close();
  const remaining = joined(rest);
  return { cards, rest: cards.length && remaining.split("\n").every((text) => !text.trim() || HEADING.test(text)) ? "" : remaining };
}

/** A note whose title asks and whose text answers is a card of its own. */
export const answers = ({ kind, title, file, body }) => kind === "note" && !file && /\?\s*$/.test(title) && !!body?.trim();
/** The cards of an entry with their keys. */
export function cardsOf(entry) {
  const { id, kind, title, file, body } = entry;
  if (file || kind === "topic" || kind === "task") return { cards: [], rest: body ?? "" };
  const { cards, rest } = cardsIn(body), occurrences = new Map();
  if (!cards.length && answers(entry)) cards.push({ type: "card", front: title, back: body, line: 0 });
  return { rest, cards: cards.map((card) => {
    const base = `${id}-${markOf(card.front)}`, n = occurrences.get(base) ?? 0;
    occurrences.set(base, n + 1);
    // Keep every suffix accepted by earlier learning databases intact.
    const key = base + (n <= 50 ? "+".repeat(n) : "+" + n);
    return { ...card, key, item: id };
  }) };
}

// ── When a card comes back: SM-2 without learning steps ─────

const EASE = { again: -0.2, hard: -0.15, good: 0, easy: 0.15 }, FIRST = { hard: 1, good: 1, easy: 4 };
function daysAfter({ days, reps }, grade, ease) {
  if (!reps) return FIRST[grade];
  const factor = { hard: 1.2, good: ease, easy: ease * 1.3 }[grade];
  const next = reps === 1 && grade === "good" ? 3 : days * (reps === 1 && grade === "hard" ? 1.5 : factor);
  return Math.min(LONGEST, Math.max(days + 1, Math.round(next)));
}
/** `state` is null for a new card. */
export function schedule(state, grade, now) {
  if (!GRADES.includes(grade)) throw new RangeError(`Unbekannte Bewertung: ${grade}`);
  const before = state ?? { ease: 2.5, days: 0, reps: 0, lapses: 0 }, ease = Math.max(1.3, Math.round((before.ease + EASE[grade]) * 100) / 100);
  if (grade === "again") return { ease, days: 0, reps: 0, lapses: before.lapses + (before.reps ? 1 : 0), due: now, last: now };
  const days = daysAfter(before, grade, before.ease);
  return { ease, days, reps: before.reps + 1, lapses: before.lapses, due: new Date(Date.parse(now) + days * DAY).toISOString(), last: now };
}
