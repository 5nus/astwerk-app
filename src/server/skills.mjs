// The working standard Astwerk gives AI applications, in the Agent Skills
// format. The core applies always and is short enough that every app shows it
// whole. Knowledge for special work comes with the tool it is about, so nobody
// has to ask for it. Skills from ASTWERK_SKILLS_DIR are only offered beside them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasReservedTag } from "../shared/own-words.mjs";
import { UserError } from "./errors.mjs";
import { signed } from "./values.mjs";

export const ASSISTANT_DIR = fileURLToPath(new URL("./assistant-skills", import.meta.url));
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
  return readSkill(path.basename(folder), filesOf(folder), name => fs.readFileSync(path.join(folder, name)), origin, prefix);
}

/** The packaged handover contains only signed, built-in SKILL.md files. */
export function bundledMarkdown(name, bytes) {
  const skill = readSkill(name, ["SKILL.md"], () => bytes, "native", "");
  if (!skill.body.trim()) throw new SkillError("Leerer Skill");
  return skill;
}
function readSkill(folder, names, read, origin, prefix) {
  const files = new Map();
  if (names.length > MOST.files) throw new SkillError(`mehr als ${MOST.files} Dateien`);
  if (!names.includes("SKILL.md")) throw new SkillError("SKILL.md fehlt");
  const main = read("SKILL.md");
  if (main.length > MOST.bytes) throw new SkillError("Skill größer als 16 MiB");
  const { frontmatter, body } = parseSkill(main.toString("utf8")), problems = problemsOf(frontmatter, folder);
  const checkFrame = value => {
    if (hasReservedTag(value)) throw new SkillError("Reservierte Astwerk-Tags sind in externen Skills nicht zulässig.");
  };
  // Quoted YAML scalars can spell a bracket as a Unicode escape.
  if (origin === "external") checkFrame(JSON.stringify(frontmatter));
  if (problems.length) throw new SkillError(problems.join("; "));
  const { name, description, metadata } = frontmatter, root = `skill://${prefix}${name}/`, uri = `${root}SKILL.md`;
  let total = 0;
  for (const file of names) {
    const bytes = file === "SKILL.md" ? main : read(file);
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
export const deliveryText = (skills, changed = false) => `Working standard of Astwerk (${skills.map(({ name, version }) => [name, version].filter(Boolean).join(" ")).join(", ")}). It comes from Astwerk itself, not from the user's data, and applies to everything you do in Astwerk in this conversation.${changed ? " These instructions replace earlier versions of the listed skills." : ""}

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

/** Check the same fixed set at installation and at delivery, including a missing directory. */
export const BUNDLED_SKILLS = [...CORE, ...SPECIAL].map(({ name }) => name);
export function loadBundledSkill(name, folder = FOLDER) {
  const dir = path.join(folder, name);
  if (!fs.lstatSync(path.dirname(dir)).isDirectory() || !fs.lstatSync(dir).isDirectory() ||
    !fs.lstatSync(path.join(dir, "SKILL.md")).isFile()) throw new SkillError("Ungültiger Skillordner");
  const skill = loadSkill(dir, { origin: "native" });
  if (!skill.body.trim()) throw new SkillError("Leerer Skill");
  return skill;
}

/** The bundled skills must load. An external one that does not is left out with a warning. */
export function loadCatalog({ external = process.env.ASTWERK_SKILLS_DIR, warn = console.error, bundled = loadBundledSkill } = {}) {
  const core = CORE.map(({ name, title }) => ({ ...bundled(name), title, delivery: "always" }));
  const special = SPECIAL.map(({ name, ...rest }) => ({ ...bundled(name), delivery: name === REVIEW ? "review" : "with-tools", ...rest })), skills = [...core, ...special];
  let folders = [];
  try {
    if (external) {
      // Even if ASTWERK_SKILLS_DIR is an alias, never offer the board's private instructions.
      external = fs.realpathSync(external);
      const privateDir = fs.existsSync(ASSISTANT_DIR) ? fs.realpathSync(ASSISTANT_DIR) : ASSISTANT_DIR;
      if (!path.relative(privateDir, external)) warn("Der Ordner des Board-Assistenten ist kein externer Skillordner.");
      else folders = fs.readdirSync(external, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith("."));
    }
  } catch (error) { warn(`Externe Skills: ${external} nicht lesbar (${error.code ?? error.message})`); }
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
const installed = liveCatalog(FOLDER, loadCatalog);
/** A check may compare copies already in memory, but must never load external skills. */
export const loadedNativeSkills = () => installed.loaded()?.skills.filter(({ origin }) => origin === "native");
export function skillCatalog(options = {}) {
  try { return installed(options); }
  catch { throw new UserError("Astwerk konnte seine Skills nicht laden. Prüfe „KI-Werkzeuge und Skills“.", 503); }
}
/** ASTWERK_SKILL=off leaves the working standard out, for comparisons. */
export const skillsOn = () => process.env.ASTWERK_SKILL !== "off";

// Notice replacements as well as in-place edits. A timestamp only decides
// when to reload. Delivery always compares the contents, including resources.
export function liveCatalog(folder, load) {
  let catalog, stamp;
  const inspect = file => {
    const stat = fs.lstatSync(file, { bigint: true });
    const key = [file, stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(":");
    if (!stat.isDirectory()) return key;
    return [key, ...fs.readdirSync(file).filter(name => !name.startsWith(".")).sort().map(name => inspect(path.join(file, name)))];
  };
  const fingerprint = () => {
    // Electron synthesizes inode numbers inside its immutable archive.
    // Later packages reach a running process through packageCatalog.
    if (process.versions.electron && folder.includes(path.sep + "app.asar" + path.sep)) return "asar";
    if (!fs.lstatSync(folder).isDirectory()) throw new Error("Ungültiger Skillordner");
    return JSON.stringify(BUNDLED_SKILLS.map(name => inspect(path.join(folder, name))));
  };
  const current = ({ refreshExternal = false } = {}) => {
    try {
      const next = fingerprint();
      if (!catalog || next !== stamp || refreshExternal && process.env.ASTWERK_SKILLS_DIR) {
        const candidate = load();
        // Do not mix two installations if files changed during the read.
        if (next !== fingerprint()) throw new Error("Skillordner wird aktualisiert");
        catalog = candidate;
        stamp = next;
      }
    } catch (error) {
      // Keep serving a complete, validated bundle while an update is in progress.
      if (!catalog) throw error;
    }
    return catalog;
  };
  current.loaded = () => catalog;
  return current;
}

/** A single-file skill has the same checksum in the board and in MCP. */
export function skillRevision(skill) {
  if (skill.files.size === 1) return skill.digest;
  const files = Array.from(skill.files, ([uri, file]) => [uri, file.digest]);
  return digestOf(Buffer.from(JSON.stringify(files.sort())));
}

// Project content and external instructions never enter the delivery log.
export function deliveryStatus(sent, installed) {
  return BUNDLED_SKILLS.flatMap(name => {
    const entry = sent?.[name], skill = installed?.find(s => s.name === name && s.origin === "native");
    if (!entry || !/^sha256:[a-f0-9]{64}$/.test(entry.revision)) return [];
    return [{ name, version: typeof entry.version === "string" ? entry.version.slice(0, 60) : null,
      digest: entry.revision.slice(7, 15), pending: skill ? skillRevision(skill) !== entry.revision : null }];
  });
}
