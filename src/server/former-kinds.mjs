// Astwerk used to sort what people wrote into findings, questions and
// decisions and to mark them as certain or outdated. Such drawers do not come
// from the subject, so they are gone: what is still open is a task, what is
// known a note, and how sure somebody is, the text says. This reads what was
// stored in the old way: data folders, exports, vaults, and calls of apps that
// still remember the old tools.
import { now } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { languageOf } from "./half-sentences.mjs";
import { METADATA_LIMITS } from "./metadata.mjs";
import { isObject, prefix, text as checkedText } from "./values.mjs";
import { describes } from "../shared/descriptions.mjs";
import { mapMentions, mentionOf } from "../shared/references.mjs";
import { FORMER_KINDS, KINDS, RELATIONS, STATUS, hasStatus } from "../shared/vocabulary.mjs";

/** What notes and exports of an earlier version may state. */
export const KNOWN_KINDS = [...KINDS, ...FORMER_KINDS], KNOWN_RELATIONS = [...RELATIONS, "contradicts"], CERTAINTY = ["confirmed", "uncertain", "outdated"];
const isFormer = (kind) => FORMER_KINDS.includes(kind);
/** Whether an entry of this kind has a status, now or before. */
export const hadStatus = (kind) => hasStatus(kind) || kind === "question" || kind === "decision";
/** What an entry of a former kind is now. Something nobody has settled yet is still to be done, and an answer is something known. */
export function kindNow(kind, status, body) {
  if (!isFormer(kind)) return kind;
  const settled = status === "done" && (kind === "decision" || (typeof body === "string" && body.trim() !== ""));
  return kind === "finding" || settled ? "note" : "task";
}

const SAYS = {
  de: { open: "Das ist ein Vorschlag und noch nicht entschieden.", active: "Darüber wird noch gesprochen, entschieden ist es nicht.", done: "Das ist so entschieden.", confirmed: "Das ist gesichert.", uncertain: "Das ist noch unsicher.",
    outdated: "Das gilt nicht mehr.", instead: (other) => `Das gilt nicht mehr. Stattdessen gilt ${other}.`, against: (other) => `Das widerspricht ${other}.`, called: (title) => `„${title}“`, field: "Hinweis" },
  en: { open: "This is a proposal and has not been decided yet.", active: "This is still being discussed and has not been decided.", done: "This has been decided.", confirmed: "This is certain.", uncertain: "This is still uncertain.",
    outdated: "This no longer holds.", instead: (other) => `This no longer holds. ${other} applies instead.`, against: (other) => `This contradicts ${other}.`, called: (title) => `“${title}”`, field: "Note" },
};
// A converted entry retains its status as a sentence at the start of
// the note. Only an explicit opening statement can qualify the rest.
// Do not treat quoted decisions elsewhere in a document as binding.
export function statedPosition({ kind, body }) {
  if (kind !== "note") return;
  for (const language of Object.values(SAYS)) {
    const begins = phrase => body === phrase || body.startsWith(phrase + "\n\n");
    if (begins(language.uncertain) || begins(language.done + " " + language.uncertain)) return "uncertain";
    if (begins(language.outdated) || body.startsWith(language.outdated + " ")) return "outdated";
    if (begins(language.done) || begins(language.done + " " + language.confirmed)) return "done";
  }
}

/** How long a text may get here. References in it can grow with the numbers an import gives. */
const ROOM = 1_000_000 - 1_000;

/** The details of an entry with a sentence more, under a name that is still free there. Nothing if they have no room for it. */
function beside(details, name, value) {
  const fields = details ?? [];
  if (!Array.isArray(fields) || fields.length >= METADATA_LIMITS.fields || value.length > METADATA_LIMITS.value) return null;
  const taken = new Set(fields.map((field) => (typeof field?.name === "string" ? field.name.toLowerCase() : "")));
  let free = name;
  for (let next = 2; taken.has(free.toLowerCase()); next += 1) free = `${name} ${next}`;
  return [...fields, { name: free, value }];
}

const isOutdated = ({ certainty, successor }) => certainty === "outdated" || !!successor;
/** What an entry is now, its marks included. What no longer holds needs nobody to do anything about it. */
export const kindOf = (entry) => (isFormer(entry.kind) && isOutdated(entry) ? "note" : kindNow(entry.kind, entry.status, entry.body));

/** Whether anything in it is stored in the old way. */
const isDated = (items, links) => items.some(({ kind, certainty, successor }) => isFormer(kind) || certainty || successor) || links.some((link) => link?.relation === "contradicts");

/**
 * The entries and links of a project as they are kept now. What a kind or a
 * mark said stands in the text as a sentence, and what pointed to another entry
 * is a link. Everything that was not concerned is the same object as before.
 * `byTitle`: the other entries are not there, so their titles stand for them.
 */
export function settled({ items, links = [] }, { byTitle = false, preserveBody = false } = {}) {
  if (!isDated(items, links)) return { items, links };
  const say = SAYS[languageOf(items.map(({ title, body }) => `${title}. ${body ?? ""}`).join("\n").slice(0, 50_000))], known = new Map(items.map(({ id, title, deleted }) => [id, deleted ? "#" + id : title]));
  const called = (id) => say.called(known.get(id).replace(/[\s\p{Cc}]+/gu, " "));
  const between = links.filter((link) => known.has(link?.from) && known.has(link.to)), joined = new Set(between.map(({ from, to }) => [from, to].sort().join()));
  const pairs = new Set(between.filter(({ relation }) => relation === "relates").map(({ from, to }) => `${from} ${to}`)), against = Map.groupBy(between.filter(({ relation }) => relation === "contradicts"), ({ from }) => from);
  // Only something to do can hold something else up. What has been settled no longer does.
  const idle = new Set(items.filter((entry) => isFormer(entry.kind) && kindOf(entry) === "note").map(({ id }) => id)), isKept = (link) => link?.relation !== "contradicts" && !(link?.relation === "blocks" && idle.has(link.from));
  const kept = links.flatMap((link) => {
    if (isKept(link)) return [link];
    if (!known.has(link.from) || !known.has(link.to)) return [{ ...link, relation: "relates" }];
    // Two entries are joined by one such link at most, whichever way it runs.
    if (pairs.has(`${link.from} ${link.to}`) || pairs.has(`${link.to} ${link.from}`)) return [];
    pairs.add(`${link.from} ${link.to}`);
    return [{ ...link, relation: "relates" }];
  });
  const notes = [];
  const entries = items.map((entry) => {
    const { id, kind, status, certainty, successor, body = "", ...rest } = entry, others = against.get(id) ?? [];
    if (!isFormer(kind) && !certainty && !successor && !others.length) return entry;
    const outdated = isOutdated(entry), next = successor && known.has(successor) ? successor : null, now = kindOf(entry);
    const said = (refer) => [outdated ? (next ? say.instead(refer(next)) : say.outdated) : kind === "decision" ? say[STATUS.includes(status) ? status : "open"] : "", certainty && !outdated ? say[certainty] : "", ...others.map(({ to }) => say.against(refer(to)))].filter(Boolean);
    const sentences = said(byTitle ? (id) => called(id).replaceAll("[[", "\\[\\[") : mentionOf);
    const text = [sentences.join(" "), body].filter(Boolean).join("\n\n"), pair = next && [id, next].sort().join();
    if (next && !joined.has(pair)) { joined.add(pair); kept.push({ from: id, to: next, relation: "relates" }); }
    const result = { id, kind: now, status: hasStatus(now) ? status ?? "open" : null, body, ...rest };
    if (text === body || (text.length + 15 * (others.length + Number(!!next)) <= ROOM && !preserveBody && !describes(result))) return { ...result, body: text };
    // Neither change a file description nor overfill the original text. With
    // no free field, keep ordinary linked notes, split only between sentences.
    const details = beside(rest.metadata, say.field, said(called).join(" "));
    if (details) return { ...result, metadata: details };
    const title = prefix(`${say.field} · ${rest.title}`, 500);
    let part = "", length = 0;
    const save = () => notes.push({ parent: id, title, body: checkedText(part, "Text") });
    for (const sentence of sentences) {
      // At most one entry number per sentence, growing to at most 16 digits.
      if (part && length + 16 + sentence.length > ROOM) {
        save();
        part = "";
        length = 0;
      }
      length += 16 + sentence.length;
      part = part ? `${part} ${sentence}` : sentence;
    }
    if (part) save();
    return result;
  });
  return { items: entries, links: kept, notes };
}

/** Supplementary notes belong to the same entry, including in the trash.
 * Allocate real IDs only after importing the originals. No invented ID can
 * capture a reference to another project in a multi-project import. */
export function keepNotes(db, project, notes = [], resolve = id => id) {
  for (const { parent, title, body } of notes) {
    const above = resolve(parent), at = now();
    const mapped = mapMentions(body, id => id ? mentionOf(resolve(id)) : undefined);
    const result = db.run(`INSERT INTO items(id, project_id, parent_id, kind, title, body, origin, review, deleted, created_at, updated_at)
      SELECT (SELECT max(floor, coalesce((SELECT max(id) FROM items), 0)) + 1 FROM id_floor WHERE kind = 'items'),
        project_id, id, 'note', ?, ?, origin, review, deleted, ?, ? FROM items WHERE project_id = ? AND id = ?`, title, checkedText(mapped, "Text"), at, at, project, above);
    if (!result.changes) throw new UserError("Der Eintrag für den Hinweis fehlt.");
    db.run("INSERT INTO links(project_id, from_id, to_id, relation, created_at) VALUES (?,?,?,'relates',?)", project, above, result.lastInsertRowid, at);
  }
}

const DATED = `kind IN (${FORMER_KINDS.map((kind) => `'${kind}'`)}) OR certainty IS NOT NULL OR successor_id IS NOT NULL`;
/** One project of a data folder, together with its trash. */
export function settleProject(db, project) {
  // Another program that opened the same folder may have been faster.
  if (!db.get(`SELECT 1 FROM items WHERE project_id = ?1 AND (${DATED}) UNION ALL SELECT 1 FROM links WHERE project_id = ?1 AND relation = 'contradicts' LIMIT 1`, project)) return;
  const rows = db.all("SELECT id, kind, status, title, body, certainty, successor_id AS successor, file, metadata, deleted FROM items WHERE project_id = ? ORDER BY id", project).map((row) => ({ ...row, metadata: JSON.parse(row.metadata) }));
  const had = db.all('SELECT id, from_id AS "from", to_id AS "to", relation FROM links WHERE project_id = ? ORDER BY id', project), { items, links, notes } = settled({ items: rows, links: had });
  const kept = new Map(links.map((link) => [link.id, link]));
  for (const { id } of had) if (!kept.has(id)) db.run("DELETE FROM links WHERE id = ?", id);
  for (const { id, relation } of had) if (kept.has(id) && kept.get(id).relation !== relation) db.run("UPDATE links SET relation = ? WHERE id = ?", kept.get(id).relation, id);
  for (const { id, from, to, relation } of links) if (!id) db.run("INSERT INTO links(project_id, from_id, to_id, relation, created_at) VALUES (?,?,?,?,?)", project, from, to, relation, now());
  // Nobody has worked on these entries: when they were last changed and whether somebody still has to look at them stays as it was.
  for (const [at, { id, kind, status, body, metadata }] of items.entries()) if (items[at] !== rows[at]) db.run("UPDATE items SET kind = ?, status = ?, body = ?, metadata = ?, certainty = NULL, successor_id = NULL WHERE id = ?", kind, status, body, metadata && JSON.stringify(metadata), id);
  keepNotes(db, project, notes);
  db.touch(project, "Astwerk", "Fragen, Entscheidungen und Einschätzungen sind jetzt Aufgaben und Notizen");
}
/** What this program has seen of a folder: the last change by another one, and the projects it could not bring up to date. */
const looked = new WeakMap();
/**
 * Brings a data folder of an earlier version up to date, each project in one
 * step of its own. That happens when it is opened, and again once another
 * program has written into it: an AI app that is still running may have started
 * with the version before. The history keeps how it was. A project this fails
 * for is left as it is and tried again the next time the folder is opened.
 */
export function settleFolder(db, warn = console.error) {
  try {
    const seen = looked.get(db) ?? { failed: new Set() }, { data_version: stamp } = db.get("PRAGMA data_version");
    if (seen.stamp === stamp) return;
    looked.set(db, Object.assign(seen, { stamp }));
    for (const { id } of db.all(`SELECT project_id AS id FROM items WHERE ${DATED} UNION SELECT project_id FROM links WHERE relation = 'contradicts'`)) {
      if (seen.failed.has(id)) continue;
      try { db.write(() => settleProject(db, id)); } catch (error) { seen.failed.add(id); warn(`Projekt #${id}: ${error.message}`); }
    }
  } catch (error) { warn(error.message); }
}

/** All kinds under which the index of changes may name what is one of these now. It does not know what had been settled. */
export const asRecorded = (kinds) => [...new Set(kinds.flatMap((kind) => ({ note: ["note", ...FORMER_KINDS], task: ["task", "question", "decision"] })[kind] ?? [kind]))];
/** The kinds an older call means. */
const asKept = (kinds) => [...new Set(kinds.flatMap((kind) => (kind === "decision" ? ["note", "task"] : [kindNow(kind)])))];

/** Fields some tools once had. */
const GONE = { record_project_outcome: ["kind", "stage"], submit_project_review: ["category"], create_project: ["template"] };
/** Chat apps keep the tools they once learned. What such a call still says in the old way is understood here, so that nobody has to connect again. */
export function understood(name, input) {
  // An import brings whole entries, whose texts can say what their kinds said. Whoever asks for a template hears that there are none.
  if (name === "manage_project" || input.template === true) return input;
  const now = (value, depth) => {
    if (!isObject(value)) return value;
    const next = { ...value };
    for (const field of GONE[name] ?? []) delete next[field];
    if (typeof next.kind === "string") next.kind = kindNow(next.kind, next.status, next.body);
    if (next.relation === "contradicts") next.relation = "relates";
    for (const field of ["kinds", "excludeKinds"]) if (Array.isArray(next[field])) next[field] = asKept(next[field]);
    if (depth) for (const field of ["items", "operations", "links", "suggestions"]) if (Array.isArray(next[field])) next[field] = next[field].map((each) => now(each, depth - 1));
    if (depth && isObject(next.fields)) next.fields = now(next.fields, depth - 1);
    return next;
  };
  // How far something had come, such a call said as a stage. Whatever is finished needs the comparison with the vision, in whichever words an app says so.
  const result = now(input, 2);
  if (name === "record_project_outcome" && input.stage !== undefined) {
    if (!["discussed", "proposed", "decided", "planned", "implemented", "verified"].includes(input.stage))
      throw new UserError("Unbekannter Wert für stage. Bitte done als true oder false angeben.");
    const finished = ["implemented", "verified"].includes(input.stage);
    if (input.done === undefined) result.done = finished;
    else if (input.done !== finished) throw new UserError("stage und done widersprechen sich. Bitte nur done angeben.");
  }
  return result;
}
