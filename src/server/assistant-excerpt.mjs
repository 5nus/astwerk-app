// What a model gets to see of a project: excerpts of a limited size, with what
// changed since its last look in front. To find those changes Astwerk keeps
// hashes and titles from that look, never the texts.
import { hash } from "node:crypto";
import { activity, vision } from "./activity.mjs";
import { blobSize } from "./blobs.mjs";
import { board } from "./board.mjs";
import { category } from "./file-types.mjs";
import { MiB } from "./limits.mjs";
import { readFile } from "./reader.mjs";
import { skillCatalog, skillsOn } from "./skills.mjs";

const BLOCK = 320, FILE = { bytes: 2 * MiB, ms: 4000, text: 32_000 };
const digest = (value) => hash("sha256", JSON.stringify(value), "hex");
const clip = (text, length) => (text?.length > length ? `${text.slice(0, length).toWellFormed()}…` : text);
const blocksOf = (text) => (text.length > BLOCK ? Array.from({ length: Math.ceil(text.length / BLOCK) }, (_, at) => digest(text.slice(at * BLOCK, (at + 1) * BLOCK)).slice(0, 16)) : []);
/** Where an excerpt has to start so that it shows what changed in a long text. */
function changedAt(text, blocks, before, length) {
  if (!before || text.length <= length) return 0;
  const first = blocks.findIndex((block, at) => block !== before[at]);
  // Without a new block either the end is gone or something other than the text changed.
  if (first < 0) return blocks.length === before.length ? 0 : text.length - length;
  return Math.max(0, first * BLOCK - 100);
}

/**
 * A project as one run sees it, whatever is edited meanwhile. `checkpoint` is what the next run compares with:
 * it follows the meaning, so positions, times and the mark for new entries do not count.
 */
export const snapshot = (db, id) => db.read(() => {
  const { project: { name }, items, links, activity: log, todos } = board(db, id), { vision: goal } = vision(db, id), entries = {};
  const folders = todos.folders.toSorted((a, b) => a.id.localeCompare(b.id)), relations = links.map(({ from, to, relation }) => ({ from, to, relation })).sort((a, b) => a.from - b.from || a.to - b.to || a.relation.localeCompare(b.relation));
  for (const item of items) {
    const { parent, kind, status, title, body, file, fileName, url, certainty } = item;
    item.groups = todos.assignments[item.id]?.toSorted();
    entries[item.id] = { signature: digest([parent, kind, status, title, body, file, fileName, url, item.groups, ...(certainty ? [certainty] : [])]), chunks: blocksOf(body), title: clip(title, 100), status, parent };
  }
  const checkpoint = { name, vision: digest(goal), visionChunks: blocksOf(goal), folders: digest(folders), entries, links: relations };
  checkpoint.hash = digest(checkpoint);
  return { checkpoint, items, folders, vision: goal, journal: log.slice(0, 8).map(({ at, summary }) => ({ at, summary: clip(summary, 180) })),
    events: activity(db, id, { changed: true, limit: 10 }).events.map(({ at, operation, reason, purpose, changes }) => ({ at, operation, reason: clip(reason, 240), purpose: clip(purpose, 140), changes: changes?.slice(0, 4) })) };
});

/** Adds the text of an attachment to its entry in the snapshot. One that cannot be read still has its title and description. */
export async function readAttachment(db, item) {
  if (!item.file || item.opened || !["text", "office", "pdf"].includes(category(item.mime))) return;
  item.opened = true;
  try {
    if (blobSize(db, item.file) > FILE.bytes) return;
    const { text } = await Promise.race([readFile({ op: "text", files: db.files, sha: item.file, mime: item.mime }), new Promise((done) => setTimeout(done, FILE.ms, {}))]);
    if (text) item.body += `\n${text.slice(0, FILE.text).toWellFormed()}`;
  } catch { /* as above */ }
}
/** Attachments that are new or changed, the latest first. */
export const changedFiles = ({ items, checkpoint }, before) => items.filter(({ id, file }) => file && before?.entries[id]?.signature !== checkpoint.entries[id].signature).sort((a, b) => b.updated.localeCompare(a.updated));

/** Whole records, the most important first, until their share of the space is used up. */
export function fill(space, rows, shape = (row) => row) {
  const out = [];
  for (const row of rows) {
    const value = shape(row);
    if ((space -= JSON.stringify(value).length + 1) < 0) break;
    out.push(value);
  }
  return out;
}
export const describe = ({ id, parent, kind, title, status, certainty, body, groups, fileName, url }, offset, length) => ({
  id, parent, kind, title: clip(title, 140), status, certainty, groups: groups?.slice(0, 4), fileName: clip(fileName, 100),
  // The host tells where a source comes from; a whole address may contain a key.
  host: URL.canParse(url) ? new URL(url).hostname : undefined,
  ...(length && body && { offset, length: body.length, excerpt: clip(body.slice(offset), length) }),
});

const advice = () => (skillsOn() ? ["astwerk-verification", "astwerk-tasks"].map((name) => clip(skillCatalog().skills.find((skill) => skill.name === name).body.trim(), 600)) : []);
/** The excerpt itself: `before` is the checkpoint of the last look, `notes` are all earlier ones, also those thrown away. */
export function excerpt({ checkpoint: now, items, folders, vision: goal, events, journal }, before, notes) {
  const old = before?.entries ?? {}, recent = items.toSorted((a, b) => b.updated.localeCompare(a.updated) || b.id - a.id), key = JSON.stringify;
  const changes = recent.filter(({ id }) => old[id]?.signature !== now.entries[id].signature), changed = new Set(changes.map(({ id }) => id)), deleted = Object.keys(old).filter((id) => !now.entries[id]);
  const earlier = new Set(before?.links.map(key)), current = new Set(now.links.map(key)), touched = ({ from, to }) => changed.has(from) || changed.has(to);
  const links = now.links.map((link) => ({ ...link, added: !earlier.has(key(link)) })), removed = (before?.links ?? []).filter((link) => !current.has(key(link)));
  // What surrounds a change matters more than the rest.
  const near = new Set(changes.map(({ parent }) => parent));
  for (const link of [...links, ...removed]) if (link.added !== false || touched(link)) near.add(link.from).add(link.to);
  const weight = ({ id, parent, kind }) => (near.has(id) || changed.has(parent) ? 2 : Number(["task", "topic", "decision"].includes(kind))), rank = (link) => (link.added ? 2 : Number(touched(link)));
  const visionOffset = changedAt(goal, now.visionChunks, before?.visionChunks, 1800), length = changes.length > 6 ? 420 : 1100;
  return {
    project: clip(now.name, 240), vision: clip(goal.slice(visionOffset), 1800), visionOffset, visionChanged: now.vision !== before?.vision,
    firstPass: !before, previousName: before && before.name !== now.name ? clip(before.name, 240) : undefined, changedCount: changes.length, deletedCount: deleted.length,
    deleted: fill(650, deleted, (id) => ({ id, title: old[id].title })), links: fill(1100, links.sort((a, b) => rank(b) - rank(a))), removed: fill(500, removed),
    foldersChanged: before?.folders !== now.folders, folders: fill(700, folders),
    unchanged: fill(3200, recent.filter(({ id }) => !changed.has(id)).sort((a, b) => weight(b) - weight(a)), (item) => describe(item, 0, weight(item) ? 360 : 160)),
    activity: fill(1250, events), journal: fill(650, journal),
    previousRemarksOnlyForAvoidingRepetition: fill(2200, notes.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)), ({ text, status, refs }) => ({ text, status, refs })), skillNotes: advice(),
    delta: fill(5300, changes, (item) => {
      const { [item.id]: prior } = old;
      return { change: prior ? "updated" : "added", before: prior && { title: prior.title, parent: prior.parent, status: prior.status }, ...describe(item, changedAt(item.body, now.entries[item.id].chunks, prior?.chunks, length), length) };
    }),
  };
}
