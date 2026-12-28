// What a branch offers to learn and what of it is due: the arithmetic beside learn.js.
import { answers, cardsOf } from "../../shared/learning.mjs";

const found = new WeakMap();
/** The cards of an entry, and whether there is something to read: a link or a file counts without words, and what is a card as a whole is no text besides. */
function contentOf(entry) {
  if (!found.has(entry)) {
    const { cards, rest } = cardsOf(entry), whole = answers(entry) && cards.length === 1 && cards[0].front === entry.title;
    found.set(entry, { cards, reads: !!(entry.file || entry.url || (rest && !whole)) });
  }
  return found.get(entry);
}
/** The way through an outline: its topics one after the other, as [{ topic, path, steps: [{ entry, cards, reads }] }]. What lies at its root belongs to `root`. */
export function course(outlined, root) {
  const groups = new Map(), stack = [{ parts: outlined, at: 0, topic: root }];
  while (stack.length) {
    const frame = stack.at(-1);
    if (frame.at === frame.parts.length) { stack.pop(); continue; }
    const part = frame.parts[frame.at++], { entry, below } = part, folder = entry.kind === "topic", topic = folder ? entry : frame.topic;
    if (!folder) {
      const { cards, reads } = contentOf(entry);
      if (reads || cards.length) {
        if (!groups.has(topic)) groups.set(topic, { topic, get path() { return part.path; }, steps: [] });
        groups.get(topic).steps.push({ entry, topic, get path() { return part.path; }, cards, reads });
      }
    }
    if (below.length) stack.push({ parts: below, at: 0, topic });
  }
  return [...groups.values()];
}
export const cardsIn = (parts) => parts.flatMap(({ steps }) => steps).flatMap(({ cards }) => cards);

/** The last moment of somebody's day: what is due by then is due today. */
export const endOfDay = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();
/** After so many days without help a card counts as mastered. */
const SETTLED = 21;
/** How many of the cards are new, due and mastered; `states` holds what is known about each by its key. */
export function standing(cards, states, until = endOfDay()) {
  const known = cards.map(({ key }) => states[key]).filter(Boolean);
  return { all: cards.length, fresh: cards.length - known.length, due: known.filter(({ due }) => due <= until).length, settled: known.filter(({ days }) => days >= SETTLED).length };
}
/** What to do now: everything due, the longest waiting first, then some new cards in the order of the tree. */
export const sitting = (cards, states, { until = endOfDay(), fresh = 20 } = {}) => [
  ...cards.filter(({ key }) => states[key]?.due <= until).sort((a, b) => states[a.key].due.localeCompare(states[b.key].due)), ...cards.filter(({ key }) => !states[key]).slice(0, fresh)];
