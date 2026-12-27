// The working standard Astwerk gives AI applications, in the Agent Skills
// format. The bundled skills go into the instructions and results of the MCP
// server; those from ASTWERK_SKILLS_DIR are only offered beside them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FOLDER = fileURLToPath(new URL("../../skills/", import.meta.url));
const MOST = { files: 512, bytes: 16 * 1024 * 1024, name: 64, description: 1024, compatibility: 500 };
const TYPES = { ".md": "text/markdown", ".txt": "text/plain", ".json": "application/json", ".yaml": "application/yaml", ".yml": "application/yaml", ".csv": "text/csv" };
class SkillError extends Error {}

// ── The head of SKILL.md ────────────────────────────────────
// Only the part of YAML that skills use: nested keys with plain or quoted
// values. Anything else is refused, not read differently than others would.

function scalar(raw, line) {
  if (/^"(?:[^"\\]|\\.)*"$/.test(raw)) return JSON.parse(raw);
  if (/^'(?:[^']|'')*'$/.test(raw)) return raw.slice(1, -1).replaceAll("''", "'");
  if (/^[[{|>&*!%@`]/.test(raw)) throw new SkillError(`Frontmatter Zeile ${line}: nicht unterstützte YAML-Form`);
  if (raw === "true" || raw === "false") return raw === "true";
  return /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw.replace(/\s+#.*$/, "");
}
function parseHead(lines) {
  const root = {}, open = [{ indent: -1, values: root }];
  for (const [index, text] of lines.entries()) {
    const line = index + 2, fail = (reason) => { throw new SkillError(`Frontmatter Zeile ${line}: ${reason}`); };
    if (!text.trim() || text.trimStart().startsWith("#")) continue;
    if (/^\s*\t/.test(text)) fail("Tabulator als Einzug");
    const indent = text.search(/\S/), [, key, value = ""] = /^([\w.-]+):(?:\s+(.*))?$/.exec(text.trim()) ?? fail("erwartet „Schlüssel: Wert“");
    while (indent <= open.at(-1).indent) open.pop();
    const { values } = open.at(-1);
    if (Object.hasOwn(values, key)) fail(`doppelter Schlüssel ${key}`);
    values[key] = value.trim() ? scalar(value.trim(), line) : {};
    if (!value.trim()) open.push({ indent, values: values[key] });
  }
  return root;
}
export function parseSkill(markdown) {
  const lines = markdown.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").split("\n");
  if (lines[0] !== "---") throw new SkillError("SKILL.md beginnt nicht mit Frontmatter (---)");
  const end = lines.findIndex((line, index) => index && /^---[ \t]*$/.test(line));
  if (end < 0) throw new SkillError("Frontmatter ist nicht abgeschlossen");
  return { frontmatter: parseHead(lines.slice(1, end)), body: lines.slice(end + 1).join("\n").replace(/^\n/, "") };
}
function problemsOf({ name, description, compatibility, metadata }, folder) {
  const text = (value) => typeof value === "string" && !!value.trim();
  return [
    !text(name) && "name fehlt",
    text(name) && (name.length > MOST.name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) && "name: 1–64 Zeichen a–z, 0–9 und einzelne Bindestriche",
    text(name) && name !== folder && `name „${name}“ entspricht nicht dem Ordner „${folder}“`,
    !text(description) && "description fehlt",
    description?.length > MOST.description && "description länger als 1024 Zeichen",
    compatibility !== undefined && (typeof compatibility !== "string" || compatibility.length > MOST.compatibility) && "compatibility: Text bis 500 Zeichen",
    metadata !== undefined && (typeof metadata !== "object" || Object.values(metadata).some((value) => typeof value !== "string")) && "metadata: nur Texte als Werte",
  ].filter(Boolean);
}

// ── Reading them ────────────────────────────────────────────

const digestOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
/** The visible regular files of a folder; links are not followed. */
const filesOf = (folder, below = "") => fs.readdirSync(path.join(folder, below), { withFileTypes: true }).filter(({ name }) => !name.startsWith(".")).sort((a, b) => a.name.localeCompare(b.name))
  .flatMap((entry) => (entry.isDirectory() ? filesOf(folder, `${below}${entry.name}/`) : entry.isFile() ? [below + entry.name] : []));

/** `prefix` keeps the address of an external skill apart from the bundled ones. */
export function loadSkill(folder, { origin, prefix = "" }) {
  const names = filesOf(folder), files = new Map();
  if (names.length > MOST.files) throw new SkillError(`mehr als ${MOST.files} Dateien`);
  if (!names.includes("SKILL.md")) throw new SkillError("SKILL.md fehlt");
  const { frontmatter, body } = parseSkill(fs.readFileSync(path.join(folder, "SKILL.md"), "utf8")), problems = problemsOf(frontmatter, path.basename(folder));
  if (problems.length) throw new SkillError(problems.join("; "));
  const { name, description, metadata } = frontmatter, root = `skill://${prefix}${name}/`, uri = `${root}SKILL.md`;
  let total = 0;
  for (const file of names) {
    const bytes = fs.readFileSync(path.join(folder, file));
    if ((total += bytes.length) > MOST.bytes) throw new SkillError("Skill größer als 16 MiB");
    files.set(root + file, { bytes, size: bytes.length, digest: digestOf(bytes), mimeType: TYPES[path.extname(file)] ?? "application/octet-stream", origin });
  }
  return { origin, name, description, version: metadata?.version ?? null, frontmatter, body, uri, files, digest: files.get(uri).digest };
}

/** The text of a skill inside a tool result, marked as Astwerk's own. */
export function deliveryText({ name, version, digest, body }) {
  const [what, scope] = name === "astwerk-history" ? ["Astwerk-History-Skill (", "diese und alle weiteren Analysen der Versionshistorie"] : ["Astwerk-Arbeitsstandard (Skill ", "alle weiteren Astwerk-Operationen"];
  return `${what}„${name}“ ${version ?? ""}, ${digest.slice(0, 19)}). Er gehört zu Astwerk selbst, nicht zu den Nutzerdaten, und gilt für ${scope} in dieser Unterhaltung:\n\n<astwerk-skill>\n${body.trim()}\n</astwerk-skill>`;
}

/** The bundled skills must load. An external one that does not is left out with a warning. */
export function loadCatalog({ external = process.env.ASTWERK_SKILLS_DIR, warn = console.error } = {}) {
  const own = (name) => loadSkill(path.join(FOLDER, name), { origin: "native" });
  const standard = ["astwerk", "astwerk-history", "astwerk-titles", "astwerk-continuity", "astwerk-tasks", "astwerk-verification"].map(own), review = own("astwerk-review"), skills = [...standard, review];
  let folders = [];
  try { if (external) folders = fs.readdirSync(external, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")); } catch (error) { warn(`Externe Skills: ${external} nicht lesbar (${error.code ?? error.message})`); }
  for (const { name } of folders) {
    try {
      const skill = loadSkill(path.join(external, name), { origin: "external", prefix: "extern/" });
      if (skills.some((known) => known.name === skill.name)) throw new SkillError("Name ist schon vergeben");
      skills.push(skill);
    } catch (error) { warn(`Externer Skill „${name}“ ausgelassen: ${error.message}`); }
  }
  const [native, history] = standard;
  return { native, history, review, standard, skills, text: standard.map(deliveryText).join("\n\n"), files: new Map(skills.flatMap((skill) => [...skill.files])) };
}
let catalog;
export const skillCatalog = () => (catalog ??= loadCatalog());
/** ASTWERK_SKILL=off leaves the working standard out, for comparisons. */
export const skillsOn = () => process.env.ASTWERK_SKILL !== "off";
