// What Astwerk has made from files and web pages, under <data>/previews:
// pictures, windows of documents, previews of pages. All of it can be made
// again. So the folder has a limit, and a disk that is full or read-only only
// means that nothing is kept.
import { hash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MiB, alpha } from "./limits.mjs";
import { once } from "./limiter.mjs";
import { rename } from "./rename.mjs";

const HOUR = 3_600_000, LONGEST = 8 * MiB, ROOM = 0.8;
const most = () => (alpha() ? { bytes: 16 * MiB, files: 128 } : { bytes: 256 * MiB, files: Infinity });
/** Bytes in each folder as far as this process knows; counted afresh after a start. */
const sizes = new Map();
const folderOf = (dir) => path.join(dir, "previews");
export const cacheFile = (dir, kind, key) => path.join(folderOf(dir), kind, `${hash("sha256", key)}.${kind ? "json" : "webp"}`);

/** The kept bytes, or null. Reading counts as use. */
export function readCached(file) {
  try {
    const bytes = fs.readFileSync(file), now = new Date();
    if (now - fs.statSync(file).mtimeMs > HOUR) fs.utimes(file, now, now, () => {});
    return bytes;
  } catch { return null; }
}

/** What was kept as JSON, or null, also if it is damaged. */
export function readKept(file) { try { return JSON.parse(readCached(file)); } catch { return null; } }

/** Removes what was used longest ago once there is too much, and then a little more, so that not every new file has to clean up. Returns what is left. */
export function prune(dir, limit = most()) {
  let entries = [], size = 0;
  try { entries = fs.readdirSync(folderOf(dir), { recursive: true, withFileTypes: true }); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const files = [];
  for (const entry of entries) {
    // Another process may clean up at the same time.
    const file = path.join(entry.parentPath, entry.name), stat = entry.isFile() && fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (file.endsWith(".tmp") && Date.now() - stat.mtimeMs > HOUR) { fs.rmSync(file, { force: true }); continue; } // left by a write that broke off
    files.push({ file, used: stat.mtimeMs, bytes: stat.size });
    size += stat.size;
  }
  const target = size > limit.bytes ? limit.bytes * ROOM : limit.bytes;
  files.sort((a, b) => b.used - a.used);
  while (files.length && (size > target || files.length > limit.files)) {
    const { file, bytes } = files.pop();
    fs.rmSync(file, { force: true });
    size -= bytes;
  }
  sizes.set(dir, size);
  return size;
}

export function writeCached(dir, file, data, limit = most()) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, data, { mode: 0o600 });
    rename(temporary, file);
    sizes.set(dir, (sizes.get(dir) ?? Infinity) + Buffer.byteLength(data));
    if (limit.files < Infinity || sizes.get(dir) > limit.bytes) prune(dir, limit);
  } catch { fs.rmSync(temporary, { force: true }); }
}

/** The picture for a key, kept or new. */
export async function keptPicture(dir, key, make) {
  const file = cacheFile(dir, "", key);
  return readCached(file) ?? once(file, async () => {
    const bytes = await make();
    writeCached(dir, file, bytes);
    return bytes;
  });
}
/** What was read from a document for a key, kept or new. */
export async function keptModel(dir, key, make) {
  const file = cacheFile(dir, "documents", key);
  return readKept(file) ?? once(file, async () => {
    const model = await make(), text = JSON.stringify(model);
    if (text.length <= LONGEST) writeCached(dir, file, text);
    return model;
  });
}
