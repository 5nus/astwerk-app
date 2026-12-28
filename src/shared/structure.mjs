// The outline of a project as somebody meets it on the map: topics, and what
// lies below them. Server and browser look at it in the same way. What stands
// out by counting alone is told as a hint. Whether something is wrong with it
// only the subject can say: an uneven map may be just right.
import { STOPWORDS, fold, stems, withinEdits, wordsOf } from "./lexical.mjs";
import { taskTopics } from "./task-topics.mjs";
import { byPosition } from "./vocabulary.mjs";

export const isTopic = ({ entry }) => entry.kind === "topic";
const hasText = ({ entry }) => !!entry.body?.trim();

/**
 * → { nodes: ID → node, top: what stands at the project level, links }.
 * A node is { entry, home, children, assigned, linked, topics, entries, depth }:
 * `home` is the node above it, `topics` and `entries` count everything below,
 * `assigned` are tasks from elsewhere a link joins to this topic, and `linked`
 * marks a task that stands here only because of such a link.
 */
export function outlineOf(items, links = []) {
  const nodes = new Map(items.map((entry) => [entry.id, { entry, home: null, children: [], assigned: [], linked: false, topics: 0, entries: 0, depth: 0 }])), top = [];
  const above = (node) => nodes.get(node.entry.parent), inside = (node, other) => { for (let at = node; at; at = at.home ?? above(at)) if (at === other) return true; return false; };
  for (const [task, topics] of taskTopics(items, links)) for (const id of topics) {
    const node = nodes.get(task), topic = nodes.get(id);
    if (above(node) === topic) continue;
    // A task nobody filed anywhere is found at the topic it is linked with, unless that lies below the task itself, by whatever way.
    if (!above(node) && !node.linked && !inside(topic, node)) Object.assign(node, { home: topic, linked: true }); else topic.assigned.push(node);
  }
  for (const node of nodes.values()) { node.home ??= above(node) ?? null; (node.home?.children ?? top).push(node); }
  const order = (a, b) => Number(a.linked) - Number(b.linked) || byPosition(a.entry, b.entry), all = top.sort(order).slice();
  for (const node of all) for (const child of node.children.sort(order)) { child.depth = node.depth + 1; all.push(child); }
  for (const node of all.toReversed()) if (node.home) { node.home.topics += node.topics + Number(isTopic(node)); node.home.entries += node.entries + Number(!isTopic(node)); }
  return { nodes, top, links };
}
export function pathOf(node) { const path = []; for (let at = node.home; at; at = at.home) path.unshift(at); return path; }
/** The topic something stands at, or null at the project level. */
export function topicOf(node) { let at = node.home; while (at && !isTopic(at)) at = at.home; return at; }
export const branchOf = (node) => { let at = node; while (at.home) at = at.home; return at; };

// ── What stands out ─────────────────────────────────────────

/** So much side by side is more than anybody takes in. */
export const WIDE = 20;
const CHAIN = 3, FEWEST = 3, FEW = 5, MANY = 40, SHARE = .5, AWAY = .6, SEVERAL = 8, QUARTER = .25, MOSTLY = .75;
const wordsIn = (text) => text.trim().split(/\s+/);
/** What every entry shows by itself: that it is a task, a note or a source, and whether it is still open. */
const SHOWN = new Set(wordsIn(`aufgaben aufgabe todo todos do dos tasks task notizen notiz notes note fragen frage questions question entscheidungen entscheidung entscheiden decisions decision decide klaeren klaerung ungeklaertes
  quellen quelle sources source belege nachweise evidence offene offen offenes open erledigt erledigtes done`));
/** Names of kinds, states, priorities and leftovers. A topic called only that says nothing about what is in it. */
const KINDS = new Set([...SHOWN, ...wordsIn(`ideen idee ideas idea vorschlaege wuensche wishes fehler bugs bug issues verbesserungen verbessern improvements improve beheben fix fixes ausbau
  sonstiges verschiedenes diverses allgemeines allgemein misc miscellaneous other others general rest unsortiert neue neues new weitere weiteres more alle old geplant planned
  dringend dringendes urgent wichtig wichtiges important spaeter later bald soon irgendwann someday prioritaet prioritaeten priority priorities backlog`)]);
/** They mean nothing beside such a name: "Offene Punkte". Alone they may be the subject, such as the points of a game. */
const VAGUE = new Set(wordsIn("punkte points dinge things sachen noch still"));
const namesOf = (title) => wordsOf(fold(title)).filter((word) => !STOPWORDS.has(word));
/** A note whose title asks. Either the answer is known and the title should say it, or it is something to be found out. */
const asks = ({ entry }) => entry.kind === "note" && /\?\s*$|^(?:offene )?frage\s*:|^(?:open )?question\s*:/iu.test(entry.title);
const saysOnly = (title, known) => { const words = namesOf(title); return words.some((word) => known.has(word)) && words.every((word) => known.has(word) || VAGUE.has(word)); };
const byKind = ({ entry }) => saysOnly(entry.title, KINDS);
/** Whether a name says only what its entries say by themselves. When such a topic goes, nothing is lost with it. */
export const saysNoMore = (title) => saysOnly(title, SHOWN);

const USUAL = 2;
/** Groups of names that differ in one letter of one long word and in nothing else. "Juni 2026" and "Juli 2026" or "Haus A" and "Haus B" are different on purpose. */
function misspelt(known) {
  const groups = new Map();
  for (const own of known) for (const [at, word] of own.words.entries()) {
    if (word.length < 6 || /\d/.test(word)) continue;
    const rest = own.words.toSpliced(at, 1).join(" ");
    // Two words that are one letter apart have a form in common with this letter left out.
    for (const form of new Set([word, ...Array.from({ length: word.length }, (_, cut) => word.slice(0, cut) + word.slice(cut + 1))])) { const key = `${at} ${rest}\n${form}`; if (!groups.has(key)) groups.set(key, []); groups.get(key).push([own, word]); }
  }
  return [...groups.values()].filter(({ length }) => length === USUAL).filter(([[a, one], [b, other]]) => a !== b && a.key !== b.key && withinEdits(one, other, 1)).map((pair) => pair.map(([own]) => own));
}
/**
 * Pairs of topics called the same or nearly so, wherever they stand; at least
 * one of them is `wanted`. A name that comes back more often is meant so, such
 * as "Technik" at each station, unless it stands side by side.
 */
function alikeAmong(topics, wanted) {
  if (!topics.some(wanted)) return [];
  const known = topics.map((node) => { const words = namesOf(node.entry.title); return { node, words, key: words.map((word) => stems(word)[0] ?? word).sort().join(" ") }; }).filter(({ key }) => key), pairs = new Map();
  const same = [...Map.groupBy(known, ({ key }) => key).values()].flatMap((group) => (group.length > USUAL ? [...Map.groupBy(group, ({ node }) => node.home).values()] : [group])).filter(({ length }) => length > 1);
  for (const [one, other] of [...same, ...misspelt(known)]) if (wanted(one.node) || wanted(other.node)) pairs.set(`${one.node.entry.id} ${other.node.entry.id}`, [one.node, other.node]);
  return [...pairs.values()];
}
/** Topics one below the other of which each has nothing but the next: whoever looks for something clicks through without a choice. */
function chainsIn(topics) {
  const next = (node) => (node.children.length === 1 && isTopic(node.children[0]) ? node.children[0] : null), found = [];
  for (const node of topics) {
    if (!next(node) || (node.home && next(node.home) === node)) continue;
    const chain = [node];
    while (next(chain.at(-1))) chain.push(next(chain.at(-1)));
    if (chain.length >= CHAIN) found.push(chain);
  }
  return found;
}
/** How many entries at a topic belong to something in other main branches and to nothing in their own. */
function pulledAway(topic, linksAt, nodes) {
  const own = branchOf(topic);
  return topic.children.filter((child) => { const others = (linksAt.get(child.entry.id) ?? []).map((id) => branchOf(nodes.get(id))); return others.length > 0 && !others.includes(own); }).length;
}

/**
 * → [{ rule, nodes, … }]. With `touched`, only what this very change has brought
 * about: nobody wants to hear with each new note that some branch has been wide
 * for a year. It holds IDs: `fresh` and `moved` as sets, `renamed` with the old
 * titles, and `left`, the places something was moved away from, with how much.
 */
export function remarksOn({ nodes, top, links }, touched = null) {
  const topics = [...nodes.values()].filter(isTopic), found = [], add = (rule, about, more) => { if (about.length) found.push({ rule, nodes: about, ...more }); };
  const is = (node, ...how) => how.some((each) => touched[each].has(node.entry.id)), named = (node) => !touched || is(node, "fresh", "renamed");
  for (const chain of chainsIn(topics)) if (!touched || chain.some((node) => is(node, "fresh", "moved"))) add("chain", chain);
  for (const [node, children] of [[null, top], ...topics.map((topic) => [topic, topic.children])]) {
    const now = children.filter(({ entry }) => entry.status !== "done"), before = touched ? now.filter((child) => !is(child, "fresh", "moved")).length : 0;
    if (now.length > WIDE && before <= WIDE) add("wide", [node], { n: now.length });
  }
  // What stood at a topic and now stands beside all of them. Somebody who goes by the topics does not come across it.
  const main = top.filter(isTopic), outside = top.filter((node) => !isTopic(node) && node.entry.status !== "done" && (!touched || is(node, "moved")));
  if (main.length >= FEWEST) add("outside", outside);
  // Subtopics that leave much over at the topic itself: whoever looks there has to search the list and all of them.
  for (const topic of topics) {
    const below = topic.children.filter(isTopic), n = topic.children.length - below.length;
    if (below.length > 1 && n >= FEW - 1 && n >= topic.entries * QUARTER && (!touched || below.some((node) => is(node, "fresh", "moved")))) add("loose", [topic], { n, of: below.length });
  }
  const all = main.reduce((sum, { entries }) => sum + entries, 0), small = main.filter(({ entries }) => entries && entries < FEW && entries * 2 <= all / main.length);
  // Many main topics that nobody has put together, or some that are far smaller than the rest.
  const several = (list) => list.length > 1 && (!touched || list.filter((node) => is(node, "fresh", "moved")).length > 1), leaves = main.filter(({ topics: below }) => !below), n = main.length, smallToo = n >= SEVERAL && several(small);
  if (n >= SEVERAL && all >= MANY && leaves.length >= n * MOSTLY && several(leaves)) add("flat", smallToo ? small : leaves, { n, of: leaves.length, small: smallToo });
  else if (smallToo) add("small", small, { n });
  for (const pair of alikeAmong(topics, named)) add("alike", pair);
  add("by-kind", topics.filter((node) => named(node) && byKind(node)));
  // Whoever rearranges much has these notes at hand anyway. Who only moves one was not asked to do more with it.
  const many = touched?.moved.size >= FEW;
  add("asks", [...nodes.values()].filter((node) => (named(node) || (many && is(node, "moved"))) && asks(node)));
  const own = topics.filter((node) => !touched || is(node, "fresh")), bare = own.filter((node) => !hasText(node));
  // In a small project two entries may be a beginning. Among many, a topic for them is one more place to look into.
  const most = nodes.size - topics.length >= MANY ? 2 : 1, inside = (node) => [...node.children, ...node.assigned];
  const single = own.filter((node) => inside(node).length > 0 && inside(node).length <= most && !inside(node).some(isTopic) && !(smallToo && small.includes(node)));
  // One new topic may well wait for more. Several at once are a decision about the outline.
  if (!touched || bare.length > 1) add("no-text", bare);
  if (!touched || single.length > 1) add("single", single, { n: single.some((node) => inside(node).length > 1) ? 2 : 1 });
  const empty = topics.filter(({ children, assigned }) => !children.length && !assigned.length);
  add(touched ? "emptied" : "empty", touched ? empty.filter((node) => is(node, "left")) : empty);
  // Another name and other entries: that is another topic under the old number, and whatever pointed to it now points there.
  if (touched) {
    const other = topics.filter((node) => { const gone = touched.left.get(node.entry.id) ?? 0; return is(node, "renamed") && gone >= FEW && gone > node.children.filter((child) => !is(child, "fresh", "moved")).length; });
    add("reused", other, { was: other.map((node) => touched.renamed.get(node.entry.id)) });
    return found;
  }

  const linksAt = new Map(), join = (a, b) => { if (!nodes.has(a) || !nodes.has(b)) return; if (!linksAt.has(a)) linksAt.set(a, []); linksAt.get(a).push(b); };
  // A source is looked for where the thing is it supports, not the other way round.
  for (const { from, to, relation } of links) { if (relation === "supports" || relation === "relates") join(from, to); if (relation === "relates") join(to, from); }
  for (const topic of topics) { const of = topic.children.length, n = of >= FEW ? pulledAway(topic, linksAt, nodes) : 0; if (n && n >= of * AWAY) add("apart", [topic], { n, of }); }
  const largest = main.toSorted((a, b) => b.entries - a.entries)[0];
  if (main.length >= 4 && all >= MANY && largest.entries > all * SHARE) add("uneven", [largest], { n: largest.entries, of: all });
  return found;
}
