// ZIP archives that need not fit into memory: written as a stream while they
// are sent, read from a file one entry at a time. Without the 64-bit extension
// one holds 4 GB and 65,534 files.
import { createHash, hash } from "node:crypto";
import fs from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { UserError } from "./errors.mjs";
import { MiB } from "./limits.mjs";
import { zipEnd, zipEntries, zipRecords } from "./zip.mjs";

export const MOST_FILES = 0xfffe;
const MOST_BYTES = 0xffff0000, LONGEST_NAME = 0xffff, SMALL = 4 * MiB;

const dosTime = (now) => ({ time: (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date: ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate() });

/**
 * The bytes of an archive with `files`: { path, bytes }, where text is
 * compressed, or { path, file, sha } for a file on the disk, which must still
 * match its hash. A large one is read twice, as size and checksum come first.
 */
export async function* zipStream(files) {
  const stamp = dosTime(new Date()), directory = [];
  let at = 0;
  for await (const { path: name, bytes, file, sha } of files) {
    const handle = bytes ? null : await open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const bad = () => new UserError(`Der Dateianhang ${path.basename(name)} ist beschädigt (Prüfsumme stimmt nicht).`, 409);
      const title = Buffer.from(name), size = bytes?.length ?? (await handle.stat()).size;
      const whole = bytes ?? (size < SMALL ? await handle.readFile() : null);
      const pieces = () => handle.createReadStream({ start: 0, end: size - 1, highWaterMark: MiB, autoClose: false });
      let crc = whole ? crc32(whole) : 0, sum = whole && sha && hash("sha256", whole);
      if (!whole) {
        const running = createHash("sha256");
        for await (const piece of pieces()) { crc = crc32(piece, crc); running.update(piece); }
        sum = running.digest("hex");
      }
      if ((whole && size !== whole.length) || (sha && sum !== sha)) throw bad();
      const data = bytes && size < SMALL && /\.(md|json)$/.test(name) ? deflateRawSync(bytes) : whole, packed = data?.length ?? size;
      if (directory.length >= MOST_FILES || at + packed > MOST_BYTES || title.length > LONGEST_NAME) throw new UserError("Der Export ist zu groß für eine ZIP-Datei. Bitte Projekte einzeln exportieren.", 413);
      const [head, entry] = zipRecords(title, { at, crc, packed, size, method: data === whole ? 0 : 8, ...stamp });
      if (data) yield Buffer.concat([head, data]);
      else {
        // Keep the original file open across both passes. Without the second
        // hash an in-place change could yield a complete but corrupt archive.
        yield head;
        const sent = createHash("sha256");
        for await (const piece of pieces()) { sent.update(piece); yield piece; }
        if (sent.digest("hex") !== sum || (await handle.stat()).size !== size) throw bad();
      }
      directory.push(entry);
      at += head.length + packed;
    } finally { await handle?.close(); }
  }
  yield zipEnd(directory, at);
}

/** A filename is opened here. An upload supplies a descriptor it still owns. */
export function openZip(file, maxEntries = MOST_FILES) {
  const borrowed = typeof file === "number", source = borrowed ? file : fs.openSync(file, "r");
  const close = () => { if (!borrowed) fs.closeSync(source); };
  try { return readDirectory(source, maxEntries, close); }
  catch (error) { close(); throw error; }
}
function readDirectory(source, maxEntries, close) {
  const { size } = fs.fstatSync(source);
  const slice = (at, length) => { const bytes = Buffer.allocUnsafe(Math.max(0, Math.min(length, size - at))); return bytes.subarray(0, fs.readSync(source, bytes, 0, bytes.length, at)); };
  const refuse = (message) => { throw new UserError(message, 415); };
  const broken = () => refuse(`Die ZIP-Datei ist beschädigt oder enthält mehr als ${maxEntries} Dateien.`);
  // Behind the directory there may be a comment of up to 64 KiB.
  const from = Math.max(0, size - 65_557), tail = slice(from, 65_557);
  let end = tail.length - 22;
  while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) broken();
  const count = tail.readUInt16LE(end + 10), length = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16), record = Buffer.from(tail.subarray(end, end + 22));
  // An entry of the directory is 46 bytes and a path.
  if (count > maxEntries || offset + length !== size - tail.length + end || end + 22 + record.readUInt16LE(20) !== tail.length || length > maxEntries * 1600) broken();
  // The directory is read on its own, so it starts at 0.
  record.writeUInt32LE(0, 16);
  record.writeUInt16LE(0, 20);
  let entries;
  try { entries = zipEntries(Buffer.concat([slice(offset, length), record]), { maxEntries }); } catch { broken(); }
  // Which of two entries with one name is meant cannot be told.
  if (entries.size !== count) refuse("Die ZIP-Datei enthält denselben Dateinamen mehrfach.");
  return { entries, close, read(name) {
    const { local, compressed, method, size: expected, crc } = entries.get(name), head = slice(local, 30);
    // Compressed bytes that outweigh their content that much are no honest archive.
    if (head.length === 30 && head.readUInt32LE(0) === 0x04034b50 && (method === 0 || method === 8) && compressed <= 2 * expected + 1024) {
      let bytes = slice(local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), compressed);
      // The output ends at the announced size, so a ZIP bomb cannot exhaust the memory.
      if (method === 8 && bytes.length === compressed) try { bytes = inflateRawSync(bytes, { maxOutputLength: Math.max(1, expected) }); } catch { bytes = null; }
      if (bytes?.length === expected && crc32(bytes) === crc) return bytes;
    }
    throw new UserError(`${name} ist in der ZIP-Datei beschädigt oder nicht lesbar.`, 415);
  } };
}
