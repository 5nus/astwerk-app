// The search of a project, the same in the browser and for chat apps.
//
// Every word has to occur, filler words aside. Only a word no entry matches is
// taken apart into the words it is made of, or read as a typing error; only if
// no entry has all words, those with the telling ones are offered as partial.
import { STOPWORDS, analyze, fold, maxEdits, newPass, skeleton, stems, withinEdits, wordsOf } from "./lexical.mjs";
import { synonymsOf } from "./synonyms.mjs";
import { entriesAt, taskTopics } from "./task-topics.mjs";
import { linkLabels } from "./markdown-fences.mjs";

// How well one word of the query matches one text.
const EXACT = 1, UMLAUT = 0.95, PREFIX = 0.8, STEM = 0.7, INFIX = 0.55, COMPOUND = 0.4, SPLIT = 0.38, SYNONYM = 0.35, TYPO = 0.3, TYPOS = 0.2;
const TITLE_WEIGHT = 10, BODY_WEIGHT = 3;
/** A partial match carries at least this share of the best one's weight; a word found by its parts counts this much. */
const PARTIAL = 0.6, PART = 0.6;
const QUESTION_WORDS = new Set(`was wer wen wem wessen wo wohin wann warum wieso weshalb welche welcher welches welchen welchem man kann koennen soll sollen muss hat haben gibt
what who why how which when where does do can should`.split(/\s+/));
/** Prefixes are no words of a compound: "Untersuchung" is not "unter" and "Suchung". */
const NOT_PARTS = new Set("unter ueber nach durch gegen zwischen wieder zurueck ohne voll inter over under with some able ment tion".split(" "));
const lower = (text) => String(text ?? "").normalize("NFC").toLocaleLowerCase("de");

/** The words of a query, and the "quoted phrases" that must occur as written. */
export const terms = (query) => Array.from(lower(query).matchAll(/"([^"]+)"|(\S+)/g), ([, phrase, word]) => (phrase ?? word).trim()).filter(Boolean);

const plainTerm = (text) => ({ raw: text, text, skel: skeleton(text), plain: true, phrase: false, joined: null, sequence: null, optional: false, pieces: null, stems: stems(text), synonyms: synonymsOf(text), typos: new Map() });
function termOf(raw, phrase) {
  let text = fold(raw).replace(/\s+/g, " ").trim();
  // "Herkunft?" asks for Herkunft; "c++" and "#42" keep their signs.
  if (!phrase) text = text.replace(/^[.,;:!?()[\]{}<>"']+|[.,;:!?()[\]{}<>"']+$/g, "") || text;
  if (!phrase && /^[\p{L}\p{N}]+$/u.test(text)) return { ...plainTerm(text), raw };
  const parts = text.match(/[\p{L}\p{N}]+/gu) ?? [], together = parts.join(""), joined = !phrase && together.length >= 3 && /[-'._]/.test(text) ? together : null;
  return { ...plainTerm(text), raw, plain: false, phrase, joined,
    sequence: parts.length > 1 ? ` ${skeleton(parts.join(" "))}` : null, stems: joined ? stems(joined) : [], synonyms: joined && synonymsOf(joined) };
}
export function parse(query) {
  const list = Array.from(String(query ?? "").normalize("NFC").matchAll(/["“„]([^"“”„]+)["“”]|(\S+)/g), ([, phrase, word]) =>
    [(phrase ?? word).trim().toLocaleLowerCase("de"), phrase !== undefined]).filter(([raw]) => raw).map(([raw, phrase]) => termOf(raw, phrase)).filter(({ text }) => text);
  const stop = ({ text }) => STOPWORDS.has(text), asks = ({ text }) => QUESTION_WORDS.has(text);
  const content = list.some((term) => term.phrase || !stop(term)), asked = list.some((term) => term.phrase || !(stop(term) || asks(term)));
  for (const term of list) term.optional = !term.phrase && content && (stop(term) || (asked && asks(term)));
  return list;
}

// ── One word in one text ────────────────────────────────────

const EMPTY = analyze("");
const literature = ({ bibliography }) => Object.values(bibliography).flat().map((value) => (value && typeof value === "object" ? Object.values(value).flat().join(" ") : value));
const searchableText = (entry) => [entry.body ?? "", entry.fileName ?? "", entry.url ?? "", ...(entry.bibliography ? literature(entry) : [])].join("\n");
// The analysis stays with the entry as long as its texts are the same.
const analysed = new WeakMap(), TEXTS = ["title", "body", "fileName", "url", "bibliography"];
function fieldsOf(entry) {
  let fields = analysed.get(entry);
  if (!fields || TEXTS.some((key) => fields[key] !== entry[key])) {
    fields = { ...Object.fromEntries(TEXTS.map((key) => [key, entry[key]])), head: analyze(entry.title), text: analyze(searchableText(entry)) };
    analysed.set(entry, fields);
  }
  return fields;
}

function synonym({ synonyms }, field) {
  if (!synonyms) return 0;
  for (const word of synonyms.words) if (field.set.has(word)) return SYNONYM;
  for (const stem of synonyms.stems) if (field.stems.has(stem)) return SYNONYM;
  return 0;
}
// Check the neighbours of every occurrence, including supplementary
// Unicode characters. An occurrence inside a word can precede a valid one.
function phraseAt(text, phrase) {
  for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + 1)) {
    const end = at + phrase.length;
    if (/[\p{L}\p{M}\p{N}]$/u.test(text.slice(Math.max(0, at - 2), at))) continue;
    if (!/^[\p{L}\p{M}\p{N}]/u.test(text.slice(end, end + 2))) return at;
  }
  return -1;
}

/** The best match of a word, typing errors aside; 0 if there is none. */
function quality(term, field) {
  if (field === EMPTY) return 0;
  const { text, skel, joined } = term, hasStem = () => term.stems.some((stem) => field.stems.has(stem));
  if (term.plain) {
    if (field.set.has(text)) return EXACT;
    // One look settles whether any word contains it at all.
    const inside = field.line.includes(skel);
    if (inside && field.line.includes(` ${skel} `)) return UMLAUT;
    if (inside && field.line.includes(` ${skel}`)) return PREFIX;
    if (hasStem()) return STEM;
    if (inside || field.folded.includes(text)) return INFIX;
    // "Entscheidungen" reaches "Architekturentscheidung".
    if (term.stems.some((stem) => stem.length >= 5 && stem !== skel && field.line.includes(stem))) return COMPOUND;
    return synonym(term, field);
  }
  if (term.phrase) {
    if (phraseAt(field.folded, text) >= 0) return EXACT;
    if (phraseAt(field.skeleton, skel) >= 0) return UMLAUT;
    // The index also appends compound spellings that never stood next to each other.
    return term.sequence && field.line.includes(term.sequence + " ") &&
      (" " + field.skeleton.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ") + " ").includes(term.sequence + " ") ? UMLAUT : 0;
  }
  if (field.folded.includes(text)) return EXACT;
  if (field.skeleton.includes(skel) || (term.sequence && field.line.includes(term.sequence))) return UMLAUT;
  if (joined) {
    if (field.set.has(joined)) return UMLAUT;
    if (hasStem()) return STEM;
    if (field.line.includes(skeleton(joined))) return INFIX;
  }
  return synonym(term, field);
}

/** Notes which words of the searched texts a term may be a mistyped form of. */
function guess(term, vocabulary) {
  const word = term.plain ? term.text : term.joined, skel = word && skeleton(word), max = skel ? maxEdits(skel) : 0;
  if (!max) return;
  const long = (stem) => stem.length >= 5, own = term.stems.filter(long);
  for (const candidate of vocabulary) {
    const other = skeleton(candidate);
    if (withinEdits(skel, other, 1)) term.typos.set(candidate, TYPO);
    // The typo may be in an inflected form: compare the stems as well.
    else if ((max > 1 && withinEdits(skel, other, max)) || (own.length && candidate.length >= 5 && Math.abs(candidate.length - word.length) <= 4
      && stems(candidate).some((stem) => long(stem) && own.some((mine) => withinEdits(mine, stem, 1))))) term.typos.set(candidate, TYPOS);
  }
}
function typoQuality({ typos }, { set }) {
  let best = 0;
  // Walk the shorter of the two.
  if (typos.size < set.size) { for (const [word, value] of typos) if (value > best && set.has(word)) best = value; }
  else for (const word of set.keys()) best = Math.max(best, typos.get(word) ?? 0);
  return best;
}
/** How often a word occurs in a text it matched; only for the order. */
function frequency(term, field) {
  if (term.typos.size) return term.typos.keys().reduce((sum, word) => sum + (field.set.get(word) ?? 0), 0);
  let literal = 0;
  for (let at = field.skeleton.indexOf(term.skel); at >= 0 && literal < 8; at = field.skeleton.indexOf(term.skel, at + term.skel.length)) literal++;
  return Math.max(literal, ...term.stems.map((stem) => field.stems.get(stem) ?? 0), ...Array.from(term.synonyms?.words ?? [], (word) => field.set.get(word) ?? 0));
}

// ── Compounds ───────────────────────────────────────────────

// A shared stem is not enough for a part: it would take "sich" for "Sicherung".
const ENDINGS = ["", "e", "n", "en", "s", "es", "er", "ern"];
const spellings = (part) => [part, ...synonymsOf(part)?.words ?? []].map(skeleton)
  .flatMap((skel) => ENDINGS.flatMap((end) => [skel + end, ...(skel.endsWith(end) && skel.length - end.length >= 4 ? [skel.slice(0, skel.length - end.length)] : [])]));

/**
 * A word as the words of the searched entries it is made of: { parts, whole:
 * true } for two or three that make up all of it, { parts, whole: false } for
 * the one long word it starts or ends with, else null.
 */
function compoundOf(term, present) {
  const word = term.text;
  if (!term.plain || term.optional || word.length < 8 || word.length > 40 || /\p{N}/u.test(word)) return null;
  const checked = new Map();
  const usable = (part) => {
    if (!checked.has(part)) checked.set(part, part.length >= 4 && !NOT_PARTS.has(part) && spellings(part).some((spelling) => present.has(spelling)));
    return checked.get(part);
  };
  // The piece itself, or without the letters that link it to the next word ("Monetarisierung-s").
  const base = (piece) => ["", "s", "es", "n", "en"].filter((end) => piece.endsWith(end)).map((end) => piece.slice(0, piece.length - end.length)).find(usable);
  const splits = [];
  const walk = (rest, parts) => {
    if (parts.length && usable(rest)) splits.push([...parts, rest]);
    for (let at = 4; parts.length < 2 && at <= rest.length - 4; at++) {
      const head = base(rest.slice(0, at));
      if (head) walk(rest.slice(at), [...parts, head]);
    }
  };
  walk(word, []);
  // The fewest parts, then the most even ones.
  const shortest = (parts) => Math.min(...parts.map(({ length }) => length));
  const [best] = splits.sort((a, b) => a.length - b.length || shortest(b) - shortest(a));
  if (best) return { parts: best.map(plainTerm), whole: true };
  let longest = "";
  for (let at = word.length - 4; at >= 8; at--)
    for (const part of [base(word.slice(0, at)), usable(word.slice(-at)) && word.slice(-at)]) if (part && part.length >= 8 && part.length > longest.length) longest = part;
  return longest ? { parts: [plainTerm(longest)], whole: false } : null;
}
/** How much of a compound the title and the text of one entry hold. */
function splitHit({ parts, whole }, { head, text }) {
  const title = parts.map((part) => quality(part, head) > 0), body = parts.map((part) => quality(part, text) > 0);
  const share = (found) => found.filter(Boolean).length / parts.length, all = share(parts.map((_, index) => title[index] || body[index]));
  return { title: SPLIT * share(title), body: SPLIT * share(body), split: true, incomplete: !whole || all < 1, share: all };
}

// ── What a person reads of a hit ────────────────────────────

const TOKEN = /[\p{L}\p{N}]+(?:[-'._][\p{L}\p{N}]+)*/gu;
/** Finds the spellings a query matched: collects them in `marks`, its words in `seen`, and returns where the first one is. */
function marker(query) {
  // A repeated word is matched once; its places belong to each text.
  const matches = new Map();
  const matching = (token) => {
    if (matches.has(token)) return matches.get(token);
    const folded = fold(token), skel = skeleton(folded), forms = wordsOf(folded), formStems = forms.flatMap(stems);
    const found = query.filter((term) => !term.optional && !term.phrase && ((term.plain && skel.includes(term.skel)) || (term.joined && forms.includes(term.joined))
      || term.stems.some((stem) => stem.length >= 5 && skel.includes(stem)) || forms.some((word) => term.typos.has(word) || term.synonyms?.words.has(word))
      || formStems.some((stem) => term.stems.includes(stem) || term.synonyms?.stems.has(stem))));
    if (matches.size < 4096 && token.length <= 128) matches.set(token, found);
    return found;
  };
  return (text, marks = null, seen = null) => {
    const folded = text.toLocaleLowerCase("de");
    let first = Infinity;
    for (const term of query) {
      const at = term.phrase ? phraseAt(folded, term.raw) : folded.indexOf(term.raw);
      if (at < 0) continue;
      marks?.add(term.raw);
      seen?.add(term);
      if (!term.optional) first = Math.min(first, at);
    }
    for (const { 0: token, index } of folded.matchAll(TOKEN)) {
      const found = matching(token);
      for (const term of found) seen?.add(term);
      if (found.some((term) => !folded.startsWith(term.raw, index))) { marks?.add(token); first = Math.min(first, index); }
    }
    return first === Infinity ? 0 : first;
  };
}

/** A window of the text around the first match, for chat apps. */
function windowAround(body, mark, marks, size = 180) {
  const plain = String(body ?? "").normalize("NFC").replace(/[#*_`>]|\[(?=[^\[\]]*\]\()|\]\([^)\]]*\)/g, "").replace(/\s+/g, " ").trim();
  const start = plain ? Math.max(0, mark(plain, marks) - Math.round(size / 3)) : 0;
  return `${start ? "…" : ""}${plain.slice(start, start + size)}${start + size < plain.length ? "…" : ""}`;
}

// A short word before a full stop belongs to a date or an abbreviation ("16. April", "z. B.").
// Start only at the beginning of a word or a punctuation run, never at
// each of its suffixes when the line contains no sentence boundary.
const SENTENCE_END = /(?<![\p{L}\p{N}])([\p{L}\p{N}]*)(?<![.!?…])[.!?…]+["“”»)]*\s+(?=[\p{Lu}\p{N}"„“«(])/gu;
const ABBREVIATED = new Set("bzw usw etc ggf inkl evtl vgl max min mio mrd std tel abs art jan feb okt nov dez".split(" "));
function sentences(line) {
  const parts = [];
  let from = 0;
  for (const { 0: end, 1: word, index } of line.matchAll(SENTENCE_END)) {
    if (word.length < 3 || ABBREVIATED.has(word.toLowerCase())) continue;
    parts.push(line.slice(from, index + end.length).trimEnd());
    from = index + end.length;
  }
  return from < line.length ? [...parts, line.slice(from)] : parts;
}
/** A line of Markdown as the words a reader sees. */
const bare = (line) => linkLabels(line.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ""), { nested: true }).replace(/!?\[\[#\d[^\[\]\n]*\]\]/g, " ")
  .replace(/\[\[|\]\]/g, "").replace(/\|/g, " ").replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
const isHeading = (line) => /^\s*#/.test(line);
const cutAt = (text, size) => (text.length > size ? `${text.slice(0, size).replace(/[\s,;:–-]+\S*$/, "")} …` : text);
/** Whole sentences from one on, about as long as `size`. */
function told(parts, from, size) {
  let text = parts[from];
  if (from && text.length < size * .3 && parts[from - 1].length + text.length < size * .8) text = `${parts[from - 1]} ${text}`;
  for (let next = from + 1; next < parts.length && text.length < size * .55 && text.length + parts[next].length < size; next++) text += ` ${parts[next]}`;
  return text;
}
/** The opening of a text, up to where a sentence ends. */
export function opening(body, size = 160) {
  const lines = String(body ?? "").split("\n").map((line) => ({ heading: isHeading(line), text: bare(line) })).filter(({ text }) => /[\p{L}\p{N}]/u.test(text));
  const line = lines.find(({ heading }) => !heading);
  return cutAt(line ? told(sentences(line.text), 0, size) : lines[0]?.text ?? "", size);
}
/** The sentence that holds most of the query, or the opening if only the title matched. */
function passage(body, query, mark, marks, size) {
  const best = (parts) => {
    let most = 0, found = null;
    for (let index = 0; index < parts.length && most < query.length; index++) {
      const seen = new Set(), at = mark(parts[index], null, seen);
      if (seen.size > most) { most = seen.size; found = { index, text: parts[index], at }; }
    }
    return found;
  };
  const lines = String(body ?? "").normalize("NFC").split("\n"), line = best(lines.map(bare));
  if (!line) return opening(body, size);
  // A heading says what follows; the words below it are the ones to read.
  const below = isHeading(lines[line.index]) ? opening(lines.slice(line.index + 1).join("\n"), size - line.text.length) : "";
  if (below) { mark(below, marks); return below; }
  // Of an endless line only the surroundings of the match are looked at.
  const near = line.text.length > 4000 ? line.text.slice(Math.max(0, line.at - 1500), line.at + 1500) : line.text;
  const parts = sentences(near), text = told(parts, best(parts)?.index ?? 0, size), at = mark(text, marks);
  // In a sentence too long for the room the match stays in sight.
  const from = text.length > size && at > size * .6 ? text.indexOf(" ", at - Math.round(size / 3)) + 1 : 0;
  return `${from ? "… " : ""}${cutAt(text.slice(from), size)}`;
}

// ── The search ──────────────────────────────────────────────

/** Keep the edges once. Storing all ancestors of every entry costs quadratic space on a chain. With `links` a branch also covers the tasks assigned to it. */
export function searchTree(items, links = []) {
  const byId = new Map(items.map((entry) => [entry.id, entry])), below = Map.groupBy(items, (entry) => entry.parent ?? null), order = new Map();
  const stack = [null];
  while (stack.length) {
    const parent = stack.pop();
    if (order.has(parent)) continue;
    if (parent !== null) order.set(parent, order.size);
    for (const { id } of (below.get(parent) ?? []).sort((a, b) => b.id - a.id)) stack.push(id);
  }
  return { byId, below, order, topics: taskTopics(items, links), entries: items, first: null };
}
function ancestors(tree, entry) {
  const path = [];
  for (let up = tree.byId.get(entry.parent); up; up = tree.byId.get(up.parent)) {
    if (path.length >= tree.byId.size - 1) throw new Error("Zyklus im Projektbaum.");
    path.push({ id: up.id, title: up.title });
  }
  return path.reverse();
}
const allows = (tree, { within = [], exclude = [], kinds = [], excludeKinds = [], statuses = [] }) => {
  for (const id of [...within, ...exclude]) if (!tree.byId.has(Number(id))) throw new Error(`Bereich #${id} nicht gefunden`);
  // One topic is enough to find a task in a branch. What stands below an excluded topic is left out; what is only assigned to it stays if it belongs anywhere else.
  const at = (roots, belongs) => entriesAt(roots.map(Number), tree.topics, tree.below, belongs), inside = at(within), outside = at(exclude, (topics, ids) => topics.every((topic) => ids.has(topic)));
  return entry => (!kinds.length || kinds.includes(entry.kind)) && !excludeKinds.includes(entry.kind) && (!statuses.length || statuses.includes(entry.status))
    && (!inside.size || inside.has(entry.id)) && !outside.has(entry.id);
};

const matched = (hit) => hit.title > 0 || hit.body > 0;
/** Words no entry matches directly: their parts if one entry has them all, else typing errors, else some of the parts. */
function explain(query, docs) {
  const unmatched = query.map((term, index) => [term, index]).filter(([, index]) => !docs.some((doc) => matched(doc.hits[index])));
  if (!unmatched.length) return;
  const vocabulary = new Set(docs.flatMap(({ head, text }) => [...head.set.keys(), ...text.set.keys()])), present = new Set(Array.from(vocabulary, skeleton));
  for (const [term, index] of unmatched) {
    const split = compoundOf(term, present), hits = split && docs.map((doc) => splitHit(split, doc));
    if (!hits?.some((hit) => !hit.incomplete)) guess(term, vocabulary);
    if (term.typos.size) for (const doc of docs) doc.hits[index] = { title: typoQuality(term, doc.head), body: typoQuality(term, doc.text) };
    else if (split) { term.pieces = split.parts; docs.forEach((doc, at) => { doc.hits[index] = hits[at]; }); }
  }
}
function score(doc, query, required, rarity, average, whole) {
  let sum = 0;
  query.forEach((term, index) => {
    const hit = doc.hits[index];
    if (!matched(hit)) return;
    const count = hit.body ? Math.max(1, frequency(term, doc.text)) : 0;
    // A long text needs more occurrences.
    sum += (hit.title * TITLE_WEIGHT + (count && hit.body * BODY_WEIGHT * (count / (count + 0.6 + 0.6 * (doc.text.length / average))))) * rarity[index] * (term.optional ? 0.2 : 1);
    const best = Math.max(hit.title, hit.body);
    if (term.optional) return;
    if (hit.split) doc.compound = true;
    else if (best <= TYPO) doc.approximate = true;
    else if (best === SYNONYM) doc.synonym = true;
  });
  const several = required.length > 1, { line } = doc.head;
  if (whole) {
    sum += line === ` ${whole} ` ? 100 : line.startsWith(` ${whole} `) ? 25 : several && line.includes(` ${whole}`) ? 20 : 0;
    if (several && doc.text.line.includes(` ${whole}`)) sum += 6;
  }
  if (several && query.every((term, index) => term.optional || doc.hits[index].title)) sum += 10;
  return sum + Number(doc.entry.kind === "topic");
}

/**
 * Finds entries. `within` and `exclude` name whole branches by an entry;
 * without a query every entry the filters allow is listed in tree order.
 * Returns { total, results: [{ item, describe({ size }) }] }; describe tells
 * { item, path, excerpt, marks, approximate, synonym, compound, partial }, with
 * a `size` in whole sentences. A tree kept by the caller makes the next search faster.
 */
export function rankItems(items, { query = "", titlesOnly = false, limit = 30, offset = 0, ...filters } = {}, tree = searchTree(items)) {
  newPass();
  const words = parse(query), required = words.filter((term) => !term.optional), key = words.length > 1 ? `${words[0].phrase} ${words[0].raw}` : null;
  // While a later word is being typed, the first one still has the same matches.
  if (key && tree.first?.key !== key) tree.first = { key, hits: new WeakMap() };
  const docs = tree.entries.filter(allows(tree, filters)).map(entry => {
    if (!words.length) return { entry, score: 0 };
    const fields = fieldsOf(entry), text = titlesOnly ? EMPTY : fields.text;
    const hits = words.map((term, index) => {
      let hit = key && !index && tree.first.hits.get(fields);
      if (!hit) hit = { title: quality(term, fields.head), body: quality(term, key && !index ? fields.text : text) };
      if (key && !index) tree.first.hits.set(fields, hit);
      return { title: hit.title, body: titlesOnly ? 0 : hit.body };
    });
    return { entry, head: fields.head, text, hits, score: 0 };
  });

  let found = docs, partial = false;
  if (words.length) {
    explain(words, docs);
    const rarity = words.map((_, index) => {
      const count = docs.reduce((sum, doc) => sum + Number(matched(doc.hits[index])), 0);
      return 0.5 + Math.log(1 + (docs.length - count + 0.5) / (count + 0.5));
    });
    found = docs.filter(({ hits }) => words.every((term, index) => term.optional || (matched(hits[index]) && !hits[index].incomplete)));
    if (!found.length && (required.length > 1 || required.some((term) => term.pieces))) {
      const worth = (hit) => (hit.incomplete ? PART * hit.share : Number(matched(hit)));
      for (const doc of docs) doc.weight = words.some((term, k) => term.phrase && !matched(doc.hits[k])) ? 0
        : words.reduce((sum, term, index) => sum + (term.optional ? 0 : rarity[index] * worth(doc.hits[index])), 0);
      const best = docs.reduce((most, doc) => Math.max(most, doc.weight), 0);
      found = best ? docs.filter((doc) => doc.weight >= best * PARTIAL) : [];
      partial = found.length > 0;
    }
    const average = found.reduce((sum, doc) => sum + doc.text.length, 0) / found.length || 1;
    const whole = skeleton(required.map((term) => (term.text.match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")).join(" ").trim());
    for (const doc of found) doc.score = score(doc, words, required, rarity, average, whole);
  }
  // Entries with the words themselves come before synonyms, those before guesses.
  const tier = (doc) => (doc.approximate ? 2 : doc.synonym ? 1 : 0), place = ({ entry }) => tree.order.get(entry.id) ?? 0;
  found = found.toSorted((a, b) => (partial ? b.weight - a.weight : 0) || tier(a) - tier(b) || b.score - a.score
    || (words.length ? String(b.entry.updated ?? "").localeCompare(String(a.entry.updated ?? "")) : 0) || place(a) - place(b));
  const shown = words.flatMap((term) => term.pieces ?? [term]), mark = marker(shown), start = Math.max(0, offset);
  // The local list walks the full ranking and describes only visible entries.
  const end = limit === Infinity ? found.length : start + Math.max(1, Math.min(500, limit));
  return { total: found.length, results: found.slice(start, end).map(({ entry, approximate = false, synonym: synonymous = false, compound = false }) => ({
    item: entry,
    describe({ size = 0, includePath = true } = {}) {
      const marks = new Set(), excerpt = size ? passage(entry.body, shown, mark, marks, size) : windowAround(entry.body, mark, marks);
      if (words.length) mark(String(entry.title ?? "").normalize("NFC"), marks);
      return { item: entry, ...(includePath && { path: ancestors(tree, entry) }), excerpt, marks: [...marks], approximate, synonym: synonymous, compound, partial };
    },
  })) };
}
export function searchItems(items, options, tree) {
  const { total, results } = rankItems(items, options, tree);
  return { total, results: results.map((hit) => hit.describe()) };
}
