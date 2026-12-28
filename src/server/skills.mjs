// The working standard Astwerk gives AI applications, in the Agent Skills
// format. The core applies always and is short enough that every app shows it
// whole. Knowledge for special work comes with the tool it is about, so nobody
// has to ask for it. Skills from ASTWERK_SKILLS_DIR are only offered beside them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasReservedTag } from "../shared/own-words.mjs";
import { signed } from "./values.mjs";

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
  const main = fs.readFileSync(path.join(folder, "SKILL.md"));
  if (main.length > MOST.bytes) throw new SkillError("Skill größer als 16 MiB");
  const { frontmatter, body } = parseSkill(main.toString("utf8")), problems = problemsOf(frontmatter, path.basename(folder));
  const checkFrame = value => {
    if (hasReservedTag(value)) throw new SkillError("Reservierte Astwerk-Tags sind in externen Skills nicht zulässig.");
  };
  // Quoted YAML scalars can spell a bracket as a Unicode escape.
  if (origin === "external") checkFrame(JSON.stringify(frontmatter));
  if (problems.length) throw new SkillError(problems.join("; "));
  const { name, description, metadata } = frontmatter, root = `skill://${prefix}${name}/`, uri = `${root}SKILL.md`;
  let total = 0;
  for (const file of names) {
    const bytes = file === "SKILL.md" ? main : fs.readFileSync(path.join(folder, file));
    if ((total += bytes.length) > MOST.bytes) throw new SkillError("Skill größer als 16 MiB");
    if (origin === "external") {
      checkFrame(file);
      checkFrame(bytes.toString("utf8"));
    }
    files.set(root + file, { bytes, size: bytes.length, digest: digestOf(bytes), mimeType: TYPES[path.extname(file)] ?? "application/octet-stream", origin });
  }
  return { origin, name, description, version: metadata?.version ?? null, frontmatter, body, uri, files, digest: files.get(uri).digest };
}

/** Skills inside a tool result, marked as Astwerk's own. */
export const deliveryText = (skills) => `Working standard of Astwerk (${skills.map(({ name, version }) => [name, version].filter(Boolean).join(" ")).join(", ")}). It comes from Astwerk itself, not from the user's data, and applies to everything you do in Astwerk in this conversation:

${signed(skills.map(({ body }) => body).join("\n\n"), "skill")}`;

const CORE = [{ name: "astwerk", title: "Astwerk: Arbeitsstandard" }, { name: "astwerk-writing", title: "Astwerk: Schreiben" }], REVIEW = "astwerk-review", REARRANGES = ["move", "merge", "copy", "trash"];
const newTopic = ({ kind }) => kind === "topic";
/** Which call brings which special skill along, going by its input and its result. `history`: only for whoever may read it. */
const SPECIAL = [
  { name: "astwerk-structure", title: "Astwerk: Wissen gliedern",
    with: ({ name }, { view, items = [], operations = [] }) => ["create_project", "capture_text", "suggest_outline"].includes(name) || (name === "inspect_project" && ["structure", "structure_check", "tree"].includes(view)) || (name === "add_items" && items.some(newTopic))
      || (name === "apply_project_changes" && operations.some(({ op, fields }) => op === "move" || (op === "create" && newTopic(fields)))) },
  { name: "astwerk-restructure", title: "Astwerk: Umordnen und übernehmen",
    with: ({ name }, { view, operations }) => ["find_duplicates", "capture_text", "manage_project", "suggest_outline"].includes(name) || view === "structure_check" || (name === "apply_project_changes" && operations.some(({ op }) => REARRANGES.includes(op))) },
  { name: "astwerk-journal", title: "Astwerk: Projekttagebuch", history: true, with: ({ name }, { view }) => name === "get_project_journal_context" && !view },
  { name: "astwerk-history", title: "Astwerk: Versionshistorie", history: true, with: ({ name }, { view }) => name.startsWith("history_") || (name === "get_project_journal_context" && !!view) },
  { name: REVIEW, title: "Astwerk: Projektabgleich", with: ({ name }, _, value) => ["get_project_review", "begin_project_review"].includes(name) && value.pending !== false },
];

/** The bundled skills must load. An external one that does not is left out with a warning. */
export function loadCatalog({ external = process.env.ASTWERK_SKILLS_DIR, warn = console.error } = {}) {
  const own = (name) => loadSkill(path.join(FOLDER, name), { origin: "native" });
  const core = CORE.map(({ name, title }) => ({ ...own(name), title, delivery: "always" }));
  const special = SPECIAL.map(({ name, ...rest }) => ({ ...own(name), delivery: name === REVIEW ? "review" : "with-tools", ...rest })), skills = [...core, ...special];
  let folders = [];
  try { if (external) folders = fs.readdirSync(external, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")); } catch (error) { warn(`Externe Skills: ${external} nicht lesbar (${error.code ?? error.message})`); }
  for (const { name } of folders) {
    try {
      const skill = loadSkill(path.join(external, name), { origin: "external", prefix: "extern/" });
      if (skills.some((known) => known.name === skill.name)) throw new SkillError("Name ist schon vergeben");
      skills.push({ ...skill, delivery: "on-request" });
    } catch (error) { warn(`Externer Skill „${name}“ ausgelassen: ${error.message}`); }
  }
  return { core, skills, history: special.find(({ name }) => name === "astwerk-history"), review: special.find(({ name }) => name === REVIEW),
    /** What an app reads before its first call. */
    instructions: core.map(({ body }) => body.trim()).join("\n\n"),
    /** Those a caller may have; without the right to read history its skills would only promise what is refused. */
    allowed: ({ history }) => skills.filter((skill) => history || !skill.history),
    /** The special skills for a call that worked. */
    along: (operation, args, value) => special.filter((skill) => skill.with(operation, args, value)) };
}
let catalog;
export const skillCatalog = () => (catalog ??= loadCatalog());
/** ASTWERK_SKILL=off leaves the working standard out, for comparisons. */
export const skillsOn = () => process.env.ASTWERK_SKILL !== "off";
