// ZIP containers. Reads stored and deflated entries, no ZIP64, no encryption;
// writes small archives in one piece.
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { UserError } from "./errors.mjs";
import { MiB, alpha } from "./limits.mjs";

const damaged = (message = "Beschädigtes Dokument.") => new UserError(message, 415);
const tooLarge = () => new UserError("Das Dokument ist entpackt zu groß.", 413);

/** The directory of the archive: name → { method, compressed, size, local, crc, mode, encrypted }. */
export function zipEntries(bytes, { maxEntries = 5000 } = {}) {
  let end = bytes.length - 22;
  // Behind the directory there may be a comment of up to 64 KiB.
  for (const first = Math.max(0, bytes.length - 65_557); end >= first && bytes.readUInt32LE(end) !== 0x06054b50;) end--;
  if (end < Math.max(0, bytes.length - 65_557)) throw damaged("Beschädigtes Dokument (ZIP-Verzeichnis fehlt).");
  const count = bytes.readUInt16LE(end + 10), entries = new Map();
  let at = bytes.readUInt32LE(end + 16), expanded = 0;
  if (bytes.readUInt32LE(end + 4) || at + bytes.readUInt32LE(end + 12) !== end ||
      end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) throw damaged();
  if (count > maxEntries || at >= bytes.length) throw damaged("Beschädigtes oder zu großes Dokument.");
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const u16 = (offset) => bytes.readUInt16LE(at + offset), u32 = (offset) => bytes.readUInt32LE(at + offset);
    const size = u32(24), name = 46 + u16(28);
    expanded += size;
    if (alpha() && (expanded > 16 * MiB || size > 8 * MiB)) throw tooLarge();
    entries.set(bytes.toString("utf8", at + 46, at + name), { encrypted: !!(u16(8) & 1), method: u16(10), crc: u32(16), compressed: u32(20), size, mode: u32(38) >>> 16, local: u32(42) });
    at += name + u16(30) + u16(32);
  }
  if (at !== end || entries.size !== count || bytes.readUInt16LE(end + 8) !== count) throw damaged();
  return entries;
}

/** One entry's bytes, or null. The output is limited, so a ZIP bomb cannot exhaust the memory. */
export function zipRead(bytes, entries, name, limit = 40 * MiB) {
  const entry = entries.get(name);
  if (!entry) return null;
  const { local, size, compressed, method } = entry;
  if (entry.encrypted) throw damaged("Verschlüsselte Dokumente werden nicht unterstützt.");
  if (size > limit) throw tooLarge();
  if (local + 30 > bytes.length || bytes.readUInt32LE(local) !== 0x04034b50) throw damaged();
  if (method !== 0 && method !== 8) throw damaged("Nicht unterstützte Kompression im Dokument.");
  const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
  let data = bytes.subarray(start, start + compressed);
  if (method === 8) {
    try { data = inflateRawSync(data, { maxOutputLength: alpha() ? Math.max(1, size) : limit }); }
    catch { throw damaged("Das Dokument ist beschädigt oder entpackt zu groß."); }
  }
  if (data.length !== size) throw damaged(method ? "Das Dokument ist beschädigt oder entpackt zu groß." : "Fehlerhafte Größe im Dokument.");
  if (crc32(data) !== entry.crc) throw damaged();
  return data;
}

/** The two records of an entry: the one in front of its bytes and the one for the directory. `at`: where the first one starts. */
export function zipRecords(name, { at, crc, packed, size, method = 8, mode = 0o644, time = 0, date = 0x21 }) {
  const common = Buffer.alloc(26), tail = Buffer.alloc(14);
  common.writeUInt16LE(20, 0); common.writeUInt16LE(0x800, 2); common.writeUInt16LE(method, 4); common.writeUInt16LE(time, 6); common.writeUInt16LE(date, 8); // names in UTF-8
  common.writeUInt32LE(crc, 10); common.writeUInt32LE(packed, 14); common.writeUInt32LE(size, 18); common.writeUInt16LE(name.length, 22);
  tail.writeUInt32LE((0o100000 | mode) * 0x10000, 6); tail.writeUInt32LE(at, 10);
  return [Buffer.concat([Buffer.from("PK\x03\x04"), common, name]), Buffer.concat([Buffer.from("PK\x01\x02\x14\x03", "latin1"), common, tail, name])];
}
/** Everything behind the last entry: the directory, which starts at `at`, and the record that closes the archive. */
export function zipEnd(records, at) {
  const directory = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(records.length, 8); end.writeUInt16LE(records.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([directory, end]);
}

/** Packs [name, bytes, mode?] into one archive, dated 1 January 1980. Every name is new and uses "/". */
export function zipWrite(files) {
  const parts = [], directory = [];
  let at = 0;
  for (const [name, content, mode] of files) {
    const bytes = Buffer.from(content), data = deflateRawSync(bytes), [head, entry] = zipRecords(Buffer.from(name), { at, crc: crc32(bytes), packed: data.length, size: bytes.length, mode });
    parts.push(head, data);
    directory.push(entry);
    at += head.length + data.length;
  }
  return Buffer.concat([...parts, zipEnd(directory, at)]);
}
