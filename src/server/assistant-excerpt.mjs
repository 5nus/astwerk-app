// What a model gets to see of a project: excerpts of a limited size, with what
// changed since its last look in front. To find those changes Astwerk keeps
// only hashes of the content, never the texts.
import { hash } from "node:crypto";
import { blobSize } from "./blobs.mjs";
import { board } from "./board.mjs";
import { category } from "./file-types.mjs";
import { MiB } from "./limits.mjs";
import { currentVision } from "./guidance.mjs";
import { readFile } from "./reader.mjs";
import { rulesOf } from "./work-rules.mjs";

const BLOCK = 320, FILE = { bytes: 2 * MiB, ms: 4000, text: 32_000 };
export const digest = (value) => hash("sha256", JSON.stringify(value), "hex");
export const clip = (text, length) => (text?.length > length ? `${text.slice(0, length).toWellFormed()}…` : text);
const blocksOf = (text) => (text.length > BLOCK ? Array.from({ length: Math.ceil(text.length / BLOCK) }, (_, at) => digest(text.slice(at * BLOCK, (at + 1) * BLOCK)).slice(0, 16)) : []);
/** Where an excerpt has to start so that it shows what changed in a long text. */
export function changedAt(text, blocks, before, length) {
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
  const { project: { name }, items, links, todos } = board(db, id), { vision: goal, vision_key } = currentVision(db, id), entries = {};
  const folders = todos.folders.toSorted((a, b) => a.id.localeCompare(b.id)), relations = links.map(({ from, to, relation }) => ({ from, to, relation })).sort((a, b) => a.from - b.from || a.to - b.to || a.relation.localeCompare(b.relation));
  for (const item of items) {
    const { parent, kind, status, title, body, file, fileName, url, certainty, successor } = item;
    item.groups = todos.assignments[item.id]?.toSorted();
    entries[item.id] = { signature: digest([parent, kind, status, title, body, file, fileName, url, item.groups, ...(certainty ? [certainty, successor] : [])]), chunks: blocksOf(body), status, parent };
  }
  const rules = rulesOf(db, id);
  const checkpoint = { name, rules: rules.version, vision: digest(goal), visionChunks: blocksOf(goal), folders: digest(folders), entries, links: relations };
  checkpoint.hash = digest(checkpoint);
  return { checkpoint, items, folders, rules: rules.body, vision_key, vision: goal };
});

/** Adds the text of an attachment to its entry in the snapshot. One that cannot be read still has its title and description. */
export async function readAttachment(db, item) {
  if (!item.file || item.opened || !["text", "office", "pdf"].includes(category(item.mime))) return;
  item.opened = true;
  try {
    if (blobSize(db, item.file) > FILE.bytes) return;
    const { text } = await Promise.race([readFile({ op: "text", files: db.files, sha: item.file, mime: item.mime }), new Promise((done) => setTimeout(done, FILE.ms, {}))]);
    if (text) { item.originalBody = item.body; item.body += `\n${text.slice(0, FILE.text).toWellFormed()}`; }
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
