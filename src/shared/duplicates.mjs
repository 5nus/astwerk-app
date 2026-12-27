// Entries of a project that may say the same thing twice. Titles, wording,
// addresses, files, kind and place are compared, not meaning. This only
// suggests; merging is a change of its own that somebody asks for.
import { STOPWORDS, analyze, fold, newPass, skeleton, stems, withinEdits } from "./lexical.mjs";
import { KIND_LABEL } from "./vocabulary.mjs";

export const LEVELS = ["exact", "probable", "related"];
const REASON = {
  exact: "Titel, Text, Art, Adresse und Datei stimmen überein", sameName: "Gleicher Name", similarName: "Fast gleicher Name", sameSpot: "An derselben Stelle im Baum", sameTopic: "Gleiches Thema",
  sameAddress: "Gleiche Adresse", sameFile: "Dieselbe Datei", sameTitle: "Gleicher Titel", similarTitle: "Fast gleicher Titel", sameWording: "Gleicher Wortlaut",
  contained: "Ein Text steckt fast vollständig im anderen", overlap: "{percent} % gemeinsame Wortfolgen", otherNumbers: "Unterschiedliche Zahlen im Titel", otherAddress: "Unterschiedliche Adressen",
  otherFile: "Unterschiedliche Dateien", linked: "Bereits verknüpft", terms: "Gemeinsame Begriffe: {terms}",
  kinds: "Verschiedene Arten ({first}, {second}) lassen sich nicht zusammenführen. Zuerst die Art angleichen.",
};
/** Reasons are German unless the interface passes its own words: AI applications read them too. */
const germanWords = { kind: (kind) => KIND_LABEL[kind], reason: (key, values = {}) => REASON[key].replace(/\{(\w+)\}/g, (_, name) => values[name]) };

const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src)$/i;
/** The same page under another spelling of its address. */
export function normalizeUrl(url) {
  if (!url) return null;
  if (!URL.canParse(url)) return String(url).trim();
  const { host, pathname, searchParams, hash } = new URL(url);
  const query = new URLSearchParams([...searchParams].filter(([name]) => !TRACKING.test(name)).sort(([a, x], [b, y]) => a.localeCompare(b) || x.localeCompare(y)));
  // Only a fragment that is a page of its own counts.
  return `${host.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}${query.size ? `?${query}` : ""}${/^#[!/]/.test(hash) ? hash : ""}`;
}
const isText = ({ kind }) => kind === "note" || kind === "document";
export const compatibleKinds = (a, b) => a.kind === b.kind || (isText(a) && isText(b));
export const mergeBlocker = (a, b, words = germanWords) => (compatibleKinds(a, b) ? null : words.reason("kinds", { first: words.kind(a.kind), second: words.kind(b.kind) }));

// Word sequences are compared by a 32 bit hash (FNV-1a).
function hash(text) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  return value >>> 0;
}
const tidy = (text) => String(text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
const profiles = new WeakMap();
/** What is compared of an entry. The same texts give the same analysis, so a profile outlasts the entry object. */
function profile(entry) {
  const head = analyze(entry.title), text = analyze(String(entry.body ?? "").replace(/\]\([^)]*\)/g, "] "));
  if (!profiles.has(text)) profiles.set(text, new WeakMap());
  const known = profiles.get(text).get(head);
  if (known && known.title === entry.title && known.body === entry.body && known.url === entry.url) return known;
  const words = text.line.split(" ").filter(Boolean), shingles = new Set(), terms = new Map(), named = new Map(), titleTerms = new Set();
  for (let index = 0; index + 3 <= words.length; index++) shingles.add(hash(words.slice(index, index + 3).join(" ")));
  for (const [{ set }, weight] of [[head, 3], [text, 1]]) for (const [word, count] of set) {
    if (word.length < 3 || STOPWORDS.has(word) || /^\p{N}+$/u.test(word)) continue;
    const stem = stems(word)[0] ?? skeleton(word);
    terms.set(stem, (terms.get(stem) ?? 0) + count * weight);
    if (!named.has(stem)) named.set(stem, word);
    if (weight === 3) titleTerms.add(stem);
  }
  const titleKey = head.line.trim();
  const made = { title: entry.title, body: entry.body, url: entry.url, titleKey, titleTerms, terms, named, shingles, line: text.line, length: words.length, address: normalizeUrl(entry.url),
    strictTitle: tidy(entry.title).toLocaleLowerCase("de"), strictBody: tidy(entry.body), numbers: (titleKey.match(/\p{N}+/gu) ?? []).join(" ") };
  profiles.get(text).set(head, made);
  return made;
}
const shared = (a, b) => { const [small, large] = a.size > b.size ? [b, a] : [a, b]; let count = 0; for (const value of small.keys()) if (large.has(value)) count++; return count; };
const jaccard = (a, b, both) => (a.size && b.size ? both / (a.size + b.size - both) : 0);

function prepare(items, links, words = germanWords) {
  newPass();
  const byId = new Map(items.map((entry) => [entry.id, entry])), docs = items.map((entry) => ({ entry, ...profile(entry) })), weights = new Map();
  let counts = null;
  /** In how many entries a word occurs. */
  const frequency = (term) => {
    if (!counts) { counts = new Map(); for (const doc of docs) for (const each of doc.terms.keys()) counts.set(each, (counts.get(each) ?? 0) + 1); }
    return counts.get(term);
  };
  return { words, links, docs, frequency,
    linked: new Set(links.flatMap(({ from, to }) => [`${from}:${to}`, `${to}:${from}`])), parents: new Set(items.map((entry) => entry.parent)),
    isAbove(a, b) { for (let up = byId.get(b.parent), n = 0; up && n < 1000; up = byId.get(up.parent), n++) if (up === a) return true; return false; },
    /** Words weighted by how rare they are. */
    vector(doc) {
      if (!weights.has(doc)) {
        const values = new Map(Array.from(doc.terms, ([term, count]) => [term, (1 + Math.log(count)) * Math.log(1 + docs.length / frequency(term))]));
        weights.set(doc, { values, norm: Math.sqrt(values.values().reduce((sum, weight) => sum + weight * weight, 0)) });
      }
      return weights.get(doc);
    } };
}
function vocabulary(context, x, y) {
  const [a, b] = [context.vector(x), context.vector(y)], [small, large] = a.values.size > b.values.size ? [b, a] : [a, b];
  const both = Array.from(small.values).filter(([term]) => large.values.has(term)).map(([term, weight]) => [term, weight, large.values.get(term)]);
  return { cosine: a.norm && b.norm ? both.reduce((sum, [, one, two]) => sum + one * two, 0) / (a.norm * b.norm) : 0,
    common: both.sort((m, n) => (n[1] + n[2]) - (m[1] + m[2])).map(([term]) => x.named.get(term)) };
}

/** How two entries relate, or null. Without `topical` only duplicates are looked for. */
function compare(context, x, y, topical = true) {
  const a = x.entry, b = y.entry, say = context.words.reason, reasons = [], because = (condition, key, values) => { if (condition) reasons.push(say(key, values)); };
  const sameTitle = !!x.titleKey && x.titleKey === y.titleKey;
  const typo = !sameTitle && x.titleKey.length >= 5 && x.numbers === y.numbers && withinEdits(x.titleKey, y.titleKey, x.titleKey.length >= 10 ? 2 : 1);
  const samePlace = (a.parent ?? null) === (b.parent ?? null), sameTopic = samePlace && a.parent !== null;
  // Topics give the tree its structure; the same name in different places is usually meant.
  if (a.kind === "topic" || b.kind === "topic")
    return a.kind === b.kind && samePlace && (sameTitle || typo) ? { level: "probable", score: sameTitle ? 0.9 : 0.75, reasons: [say(sameTitle ? "sameName" : "similarName"), say("sameSpot")] } : null;
  // A merge can keep the source below its target; that is not a duplicate again.
  const [outer, inner] = context.isAbove(a, b) ? [x, y] : context.isAbove(b, a) ? [y, x] : [];
  if (inner?.length >= 3 && outer.line.includes(inner.line)) return null;
  const sameAddress = !!x.address && x.address === y.address, sameFile = !!a.file && a.file === b.file;
  if (a.kind === b.kind && a.status === b.status && x.strictTitle === y.strictTitle && x.strictBody === y.strictBody && x.address === y.address && (a.file ?? null) === (b.file ?? null))
    return { level: "exact", score: 1, reasons: [say("exact"), ...(samePlace ? [say("sameTopic")] : [])] };

  const smaller = Math.min(x.shingles.size, y.shingles.size), overlap = smaller >= 5 ? shared(x.shingles, y.shingles) : 0;
  const text = jaccard(x.shingles, y.shingles, overlap), contained = smaller >= 5 && Math.min(x.length, y.length) >= 15 ? overlap / smaller : 0;
  const sameText = x.length >= 8 && x.line === y.line, near = sameText || text >= 0.6 || contained >= 0.85;
  const titleWords = shared(x.titleTerms, y.titleTerms), title = jaccard(x.titleTerms, y.titleTerms, titleWords), similarTitle = sameTitle || typo || (title >= 0.75 && titleWords >= 2);
  const compatible = compatibleKinds(a, b), linked = context.linked.has(`${a.id}:${b.id}`);
  // Signs that they are two things after all.
  const otherNumbers = !!x.numbers && !!y.numbers && x.numbers !== y.numbers && !sameText && !sameAddress && !sameFile;
  const otherAddress = !!x.address && !!y.address && !sameAddress && !near && !sameFile, otherFile = !!a.file && !!b.file && !sameFile && !near;
  const probable = !(otherNumbers || otherAddress || otherFile || linked || inner) && (sameFile || near || (sameAddress && (a.kind === b.kind || similarTitle))
    || (compatible && sameTitle && (!x.length || !y.length || text >= 0.25)) || (compatible && similarTitle && (text >= 0.3 || (!x.length && !y.length))));
  let words = null;
  if (!probable && !sameAddress && !sameFile && !sameTitle && !near) {
    if (!topical) return null;
    words = vocabulary(context, x, y);
    const { cosine, common } = words;
    if (!((title >= 0.5 && titleWords >= 2) || text >= 0.2 || contained >= 0.4 || (cosine >= 0.3 && common.length >= 3) || (cosine >= 0.18 && common.length >= 5))) return null;
  }
  because(sameAddress, "sameAddress");
  because(sameFile, "sameFile");
  because(similarTitle, sameTitle ? "sameTitle" : "similarTitle");
  if (sameText) because(true, "sameWording");
  else if (contained >= 0.85 && text < 0.6) because(true, "contained");
  else because(text >= 0.15, "overlap", { percent: Math.round(text * 100) });
  because(otherNumbers && similarTitle, "otherNumbers");
  because(otherAddress, "otherAddress");
  because(otherFile, "otherFile");
  because(linked, "linked");
  because(sameTopic, "sameTopic");
  const place = samePlace ? 0.02 : 0;
  const score = probable ? Math.min(0.99, 0.5 + 0.25 * Math.max(text, contained) + 0.15 * (sameTitle ? 1 : title) + (sameAddress || sameFile ? 0.2 : 0) + place)
    : Math.min(0.49, 0.1 + 0.2 * Math.max(text, title, words?.cosine ?? 0.5) + place);
  return { level: probable ? "probable" : "related", score: Math.round(score * 100) / 100, reasons, common: words?.common.slice(0, 4) };
}

/** A folded word the way the entry writes it ("waermepumpe" → "wärmepumpe"). */
function spelled({ title, body }, words) {
  const found = new Map(words.map((word) => [word, null]));
  for (const [token] of `${title} ${body ?? ""}`.normalize("NFC").toLocaleLowerCase("de").matchAll(/[\p{L}\p{N}]+/gu)) { const key = fold(token); if (found.get(key) === null) found.set(key, token); }
  return Array.from(found, ([word, token]) => token ?? word);
}
/** `a` is the entry to keep, `b` the one to merge into it. */
function suggest({ words }, { level, score, reasons, common }, a, b) {
  const blocker = mergeBlocker(a, b, words);
  return { level, score, reasons: common?.length ? [...reasons, words.reason("terms", { terms: spelled(a, common).join(", ") })] : reasons, a, b, mergeable: !blocker, blocker };
}
/** Which of two a merge should keep: the one with clearly more to it, else the older one. */
function ordered(context, x, y) {
  const a = x.entry, b = y.entry;
  if (context.isAbove(a, b)) return [a, b];
  if (context.isAbove(b, a)) return [b, a];
  const weight = ({ entry, length }) => (entry.file ? 4 : 0) + (entry.url ? 1 : 0) + Math.min(3, Math.floor(length / 50))
    + Math.min(2, context.links.filter(({ from, to }) => from === entry.id || to === entry.id).length) + (context.parents.has(entry.id) ? 2 : 0);
  return (weight(y) - weight(x) || a.id - b.id) < 0 ? [a, b] : [b, a];
}
const closest = (p, q) => LEVELS.indexOf(p.level) - LEVELS.indexOf(q.level) || q.score - p.score || p.x.entry.id - q.x.entry.id || p.y.entry.id - q.y.entry.id;
const atLeast = (level, minimum) => LEVELS.indexOf(level) <= LEVELS.indexOf(minimum);

/** Prepares a project once for questions about single entries; the asked one is always `b`. */
export function comparator(items, { links = [], words } = {}) {
  const context = prepare(items, links, words);
  return { similarTo(id, { minLevel = "probable", limit = 5 } = {}) {
    const own = context.docs.find(({ entry }) => entry.id === Number(id));
    if (!own) return [];
    return context.docs.filter((doc) => doc !== own).map((doc) => ({ ...compare(context, own, doc, minLevel === "related"), x: doc, y: own }))
      .filter(({ level }) => level && atLeast(level, minLevel)).sort(closest).slice(0, limit).map((found) => suggest(context, found, found.x.entry, own.entry));
  } };
}

/** Pairs worth a look: they share an address, a file, a title, rare words or word sequences. Comparing every pair would not scale. */
function candidates({ docs, frequency }) {
  const buckets = new Map();
  // A strong sign is enough alone; single words and sequences need a second. An overfull bucket is a common word.
  const put = (key, index, cap, strength = 1) => {
    if (!buckets.has(key)) buckets.set(key, { cap, strength, members: [] });
    const { members } = buckets.get(key);
    if (members.length <= cap) members.push(index);
  };
  docs.forEach((doc, index) => {
    if (doc.address) put(`address ${doc.address}`, index, Infinity, 2);
    if (doc.entry.file) put(`file ${doc.entry.file}`, index, Infinity, 2);
    put(`title ${doc.titleKey}`, index, Infinity, 2);
    if (doc.length >= 8) put(`line ${hash(doc.line)}`, index, Infinity, 2);
    for (const term of doc.titleTerms) put(`word ${term}`, index, 40);
    // A sample of the sequences, chosen by value, so that both sides pick the same ones.
    let smallest = Infinity;
    for (const value of doc.shingles) { if (value % 16 === 0) put(value, index, 12); smallest = Math.min(smallest, value); }
    if (smallest !== Infinity) put(smallest, index, 12);
    const rare = Array.from(doc.terms.keys(), (term) => [frequency(term), term]).filter(([count]) => count >= 2 && count <= 12).sort((a, b) => a[0] - b[0]);
    for (const [, term] of rare.slice(0, 12)) put(`rare ${term}`, index, 12);
    if (doc.titleKey.length >= 5 && doc.titleKey.length <= 40) {
      const letters = ` ${doc.titleKey} `, trigrams = new Set(Array.from({ length: letters.length - 2 }, (_, at) => letters.slice(at, at + 3)));
      for (const trigram of Array.from(trigrams, hash).sort((a, b) => a - b).slice(0, 4)) put(`letters ${trigram}`, index, 30);
    }
  });
  const pairs = new Map();
  for (const { cap, strength, members } of buckets.values()) {
    if (members.length < 2 || members.length > cap) continue;
    // Hundreds of equal titles would pair quadratically: each meets its next twenty.
    members.forEach((one, at) => { for (const two of members.slice(at + 1, at + 21)) { const pair = one * docs.length + two; pairs.set(pair, (pairs.get(pair) ?? 0) + strength); } });
  }
  return Array.from(pairs).filter(([, strength]) => strength >= 2).map(([pair]) => [docs[Math.floor(pair / docs.length)], docs[pair % docs.length]]);
}

/** All similar pairs, the closest first: { total, counts, pairs: [{ level, score, reasons, a, b, mergeable, blocker }] }. */
export function findDuplicates(items, { links = [], minLevel = "probable", limit = 50, offset = 0, words } = {}) {
  const context = prepare(items, links, words), counts = { exact: 0, probable: 0, related: 0 }, found = [];
  for (const [x, y] of candidates(context)) {
    const result = compare(context, x, y);
    if (!result) continue;
    counts[result.level]++;
    if (atLeast(result.level, minLevel)) found.push({ ...result, x, y });
  }
  const start = Math.max(0, offset);
  return { total: found.length, counts, pairs: found.sort(closest).slice(start, start + Math.max(1, Math.min(500, limit))).map((pair) => suggest(context, pair, ...ordered(context, pair.x, pair.y))) };
}
