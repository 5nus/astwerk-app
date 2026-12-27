// The parts of an Office file: a ZIP container whose XML parts point to each other.
import path from "node:path";
import { parseXml } from "./xml.mjs";
import { zipEntries, zipRead } from "./zip.mjs";

export function openOffice(bytes) {
  const entries = zipEntries(bytes);
  const read = (name) => zipRead(bytes, entries, name), text = (name) => read(name)?.toString("utf8") ?? null;
  return {
    names: [...entries.keys()], has: (name) => entries.has(name), read, text,
    xml(name, options) { const source = text(name); return source === null ? null : parseXml(source, options); },
    /** What a part refers to: id → { type, target, external }. */
    relations(part) {
      const folder = path.posix.dirname(part), found = new Map();
      for (const relation of this.xml(path.posix.join(folder, "_rels", `${path.posix.basename(part)}.rels`), { local: true })?.all("Relationship") ?? []) {
        const { Id: id, Type: type = "", Target: target = "", TargetMode: mode } = relation.attributes, external = mode === "External";
        found.set(id, { type: type.split("/").at(-1), external, target: external ? target : target.startsWith("/") ? target.slice(1) : path.posix.normalize(path.posix.join(folder, target)) });
      }
      return found;
    },
  };
}
