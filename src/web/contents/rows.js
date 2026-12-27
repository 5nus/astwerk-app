// The arithmetic of the contents (contents.js): which entries they show, in which
// order, and how a timeline divides them. A row is { entry, type, topic, path,
// origin, order }: an entry, its kind and author as people read them, the topic it
// lies in with the titles leading there, and its place in the whole tree. No DOM.
import { fold } from "../../shared/lexical.mjs";
import { terms } from "../../shared/search.mjs";

/** What a list can be ordered by, with the direction that is useful first. */
export const SORTS = { topic: 1, title: 1, type: 1, status: 1, updated: -1, created: -1, origin: 1 };
const names = new Intl.Collator("de", { numeric: true, sensitivity: "base" }), STATES = ["open", "active", "done"];

/** How many rows there are of each type, most frequent first. */
export const typeCounts = (rows) => Array.from(Map.groupBy(rows, ({ type }) => type), ([type, { length: count }]) => ({ type, count })).sort((a, b) => b.count - a.count || names.compare(a.type, b.type));

/** Folding a long text takes time, so each entry and each path is folded once. */
const folded = new WeakMap();
function textOf(owner, texts) {
  if (!folded.has(owner)) folded.set(owner, fold(texts.filter(Boolean).join("\n")));
  return folded.get(owner);
}
/** The rows of the chosen types (none chosen: all) in which every typed word occurs. */
export function narrow(rows, { types = [], query = "" }) {
  const words = terms(query).map(fold);
  return rows.filter(({ entry, type, path }) => (!types.length || types.includes(type))
    && words.every((word) => textOf(entry, [entry.title, entry.body, entry.fileName, entry.url]).includes(word) || textOf(path, path).includes(word)));
}

const byTime = (field) => ({ entry: a }, { entry: b }) => (a[field] < b[field] ? -1 : Number(a[field] > b[field])), byWord = (name) => (a, b) => names.compare(a[name], b[name]);
const COMPARE = {
  topic: (a, b) => a.order - b.order, title: ({ entry: a }, { entry: b }) => names.compare(a.title, b.title), type: byWord("type"), origin: byWord("origin"),
  status: ({ entry: a }, { entry: b }) => STATES.indexOf(a.status) - STATES.indexOf(b.status), updated: byTime("updated"), created: byTime("created"),
};
/** Only some kinds have a state; the others come after them in both directions. */
const without = ({ entry }) => Number(!entry.status);
export const arrange = (rows, { by, dir = SORTS[by] }) => rows.toSorted((a, b) => (by === "status" && without(a) - without(b)) || COMPARE[by](a, b) * dir || a.order - b.order);

const two = (n) => String(n).padStart(2, "0");
/** Rows that stand in order of time, by day, where the person looking lives: [{ key: "2026-01-31", date, rows }]. */
export function byDay(rows, field) {
  const days = [];
  for (const row of rows) {
    const at = new Date(row.entry[field]), key = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
    if (days.at(-1)?.key !== key) days.push({ key, date: new Date(at.getFullYear(), at.getMonth(), at.getDate()), rows: [] });
    days.at(-1).rows.push(row);
  }
  return days;
}
/**
 * The bars above the timeline, oldest first: [{ key, date, yearly, count }] for days that stand latest first.
 * Months without an entry count too, else a pause would be invisible. More than `most` months become years.
 */
export function density(days, most = 36) {
  if (!days.length) return [];
  const [to, from] = [days[0], days.at(-1)].map(({ date }) => date.getFullYear() * 12 + date.getMonth()), yearly = to - from >= most, bars = [];
  for (let at = yearly ? from - (from % 12) : from; at <= to; at += yearly ? 12 : 1) {
    const year = Math.floor(at / 12), key = yearly ? String(year) : `${year}-${two((at % 12) + 1)}`;
    bars.push({ key, yearly, date: new Date(year, at % 12), count: days.reduce((sum, day) => sum + (day.key.startsWith(key) ? day.rows.length : 0), 0) });
  }
  return bars;
}
