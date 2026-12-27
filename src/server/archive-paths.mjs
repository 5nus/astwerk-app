// Local imports may yield to another task between listing a directory and
// reading its files. Keep the selection tied to those files, not their names.
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import fs from "node:fs";
import path from "node:path";
import { UserError } from "./errors.mjs";
import { place as publish } from "./rename.mjs";

const changed = () => new UserError("Datei oder Ordner wurde ausgetauscht, geändert oder ist nicht sicher zugänglich.", 409);
const stat = file => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const same = (a, b) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) => same(a, b) && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs && a.nlink === b.nlink;
function checkPath(file, expected, compare = unchanged) {
  try {
    if (!compare(expected, stat(file)) || path.relative(file, fs.realpathSync.native(file))) throw changed();
  } catch (error) {
    if (error.code === "EACCES" || error.code === "EPERM") throw new UserError("Kein Lesezugriff auf diese Datei.", 403);
    throw changed();
  }
}
function checkHandle(fd, file, expected, compare = unchanged) {
  checkPath(file, expected, compare);
  if (!compare(expected, fs.fstatSync(fd, { bigint: true }))) throw changed();
  if (process.platform === "linux" && fs.realpathSync.native(`/proc/self/fd/${fd}`) !== file) throw changed();
}

export function selection(place, directory = false) {
  const file = path.resolve(place), before = stat(file);
  if (directory ? !before?.isDirectory() : !before?.isFile() || before.nlink !== 1n) throw changed();
  const check = () => checkPath(file, before);
  check();
  const size = Number(before.size);
  function open() {
    check();
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      const verify = () => checkHandle(fd, file, before);
      verify();
      return { fd, verify, close: () => fs.closeSync(fd) };
    } catch (error) {
      if (fd !== undefined) fs.closeSync(fd);
      if (["ELOOP", "ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) throw changed();
      if (["EACCES", "EPERM"].includes(error.code)) throw new UserError("Kein Lesezugriff auf diese Datei.", 403);
      throw error;
    }
  }
  function read() {
    const source = open();
    try {
      const bytes = Buffer.alloc(size);
      for (let at = 0; at < size;) {
        const count = fs.readSync(source.fd, bytes, at, size - at, at);
        if (!count) throw changed();
        at += count;
      }
      source.verify();
      return bytes;
    } finally { source.close(); }
  }
  return { size, open, read, check };
}

// On Linux, create children relative to the verified open directory. An
// ancestor replaced during creation cannot redirect writes elsewhere.
export function inside(dir, expected, name, create) {
  checkPath(dir, expected, same);
  if (process.platform !== "linux") return create(path.join(dir, name));
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    checkHandle(fd, dir, expected, same);
    return create(path.join(`/proc/self/fd/${fd}`, name));
  } finally { fs.closeSync(fd); }
}
function makeDirectory(dir) {
  const missing = [];
  let folder = dir, existing;
  while (!(existing = stat(folder))) {
    if (folder === path.dirname(folder)) throw changed();
    missing.push(path.basename(folder));
    folder = path.dirname(folder);
  }
  if (!existing.isDirectory()) throw changed();
  checkPath(folder, existing, same);
  for (const name of missing.reverse()) {
    inside(folder, existing, name, file => fs.mkdirSync(file, { mode: 0o700 }));
    folder = path.join(folder, name);
    existing = stat(folder);
    if (!existing?.isDirectory()) throw changed();
    checkPath(folder, existing, same);
  }
  return existing;
}

/** Exclusive, private files even when the process has a permissive umask. */
export function folderWriter(target) {
  const root = path.resolve(target), folders = new Map([[root, makeDirectory(root)]]);
  if (fs.readdirSync(root).length) throw new UserError(`Der Zielordner ${target} ist nicht leer.`);
  return (name, bytes) => {
    const file = path.resolve(root, name), relative = path.relative(root, file);
    if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) throw changed();
    let dir = root;
    for (const step of relative.split(path.sep).slice(0, -1)) {
      const child = path.join(dir, step);
      if (!folders.has(child)) {
        inside(dir, folders.get(dir), step, place => fs.mkdirSync(place, { mode: 0o700 }));
        const made = stat(child);
        if (!made?.isDirectory()) throw changed();
        folders.set(child, made);
      }
      dir = child;
    }
    const parent = folders.get(dir);
    inside(dir, parent, path.basename(file), place => {
      const fd = fs.openSync(place, "wx", 0o600);
      try {
        const created = fs.fstatSync(fd, { bigint: true });
        if (created.nlink !== 1n) throw changed();
        checkPath(dir, parent, same);
        checkHandle(fd, file, created);
        fs.writeFileSync(fd, bytes);
        const after = fs.fstatSync(fd, { bigint: true });
        if (after.nlink !== 1n || after.size !== BigInt(Buffer.byteLength(bytes))) throw changed();
        checkHandle(fd, file, after);
      } finally { fs.closeSync(fd); }
    });
  };
}

/** Publish an archive only after the stream has completed. Giving the
 * temporary file its name fails if another writer already took it.
 * Cleanup must never unlink the destination or another writer's file. */
export async function writeArchive(target, bytes) {
  const dir = path.dirname(target), parent = stat(dir), name = `.astwerk-${randomUUID()}.part`, file = path.join(dir, name);
  const exists = () => new UserError(`Die Datei ${target} gibt es bereits.`);
  if (!parent?.isDirectory()) throw changed();
  checkPath(dir, parent, same);
  if (stat(target)) throw exists();
  const fd = inside(dir, parent, name, place => fs.openSync(place, "wx", 0o600));
  const created = fs.fstatSync(fd, { bigint: true });
  let stream;
  try {
    checkHandle(fd, file, created);
    stream = fs.createWriteStream(file, { fd, autoClose: true, flush: true });
    await pipeline(bytes, stream);
    const complete = stat(file);
    if (!same(created, complete) || complete.nlink !== 1n || complete.size !== BigInt(stream.bytesWritten)) throw changed();
    inside(dir, parent, name, place => {
      checkPath(file, complete);
      if (!same(complete, stat(place))) throw changed();
      publish(place, path.join(path.dirname(place), path.basename(target)));
      // On FAT and exFAT Windows derives the number of a file from its place in the folder, so the new name has changed it.
      const named = stat(target), kept = same(complete, named) || (process.platform === "win32" && named?.isFile() && named.size === complete.size && named.mtimeNs === complete.mtimeNs);
      if (!kept || !same(parent, stat(dir))) throw changed();
    });
  } catch (error) {
    if (error.code === "EEXIST") throw exists();
    if (["EPERM", "EOPNOTSUPP", "ENOTSUP", "EXDEV"].includes(error.code))
      throw new UserError("ZIP-Datei kann hier nicht sicher abgelegt werden. Bitte einen anderen Zielordner wählen.");
    throw error;
  } finally {
    if (!stream) fs.closeSync(fd);
    if (same(parent, stat(dir))) inside(dir, parent, name, place => {
      if (same(created, stat(place))) fs.unlinkSync(place);
    });
  }
}
