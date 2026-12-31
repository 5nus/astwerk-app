// Local, read-only checks. Never start a model or client, use a network, or load external skills here.
import { toolIssues } from "./assistant-events.mjs";
import { assistantSkillIssues } from "./assistant-skills.mjs";
import { INLINE_FILES, OPERATIONS } from "./operations.mjs";
import { BUNDLED_SKILLS, loadBundledSkill, loadedNativeSkills, skillsOn } from "./skills.mjs";

const tools = new Map([...OPERATIONS, INLINE_FILES].map(operation => [operation.name, operation]));

// Arguments can look exactly like tools, e.g. create_folder in apply_project_changes.
const inputNames = new Set(["request_id", "instance_id", "work_id", "vision_check", "vision_key", "task_result", "automatic_tasks", "work_rules"]);
function collectInputs(schema) {
  if (!schema || typeof schema !== "object") return;
  for (const key of Object.keys(schema.properties ?? {})) inputNames.add(key);
  for (const choice of schema.enum ?? []) inputNames.add(choice);
  if (typeof schema.const === "string") inputNames.add(schema.const);
  for (const child of Object.values(schema)) collectInputs(child);
}
for (const operation of tools.values()) collectInputs(operation.input);

// Skip prohibitions, qualified client aliases and incomplete identifiers.
// Only names, never snippets or parse errors, may leave this process.
function* references(text, pattern) {
  for (const match of text.matchAll(pattern)) {
    const [, name, view] = match;
    if (name.includes("__")) continue;
    const before = text.slice(Math.max(0, match.index - 60), match.index);
    const end = match.index + match[0].length;
    const after = text.slice(end, end + 32);
    if (/\b(?:never|not|don['’]t|avoid|nicht|niemals|kein)\b[^.!?;,\n]*$/i.test(before)
        || /^(?:[-/]|\s+(?:nicht|niemals|is obsolete|is deprecated|ist veraltet)\b)/i.test(after)) continue;
    yield { name, view };
  }
}

// A field like expected_revision, a nested edit like create_folder or a tool
// hidden by a person's permissions is not evidence that a skill is outdated.
// Only check explicit references against the full server schema. One actionable
// finding per skill, even if the same instruction occurs in several places.
function incompatible(body, operations) {
  const clean = body.replaceAll("`", "");
  const dependencies = [
    /\bskill:\/\/(astwerk-[a-z0-9-]{1,56})\/SKILL\.md\b/g,
    /\b(?:[Ff]ollow|[Ff]olge)\s+(astwerk-[a-z0-9-]{1,56})\b/g,
    /\b[Ii]ts\s+(astwerk-[a-z0-9-]{1,56})\s+instructions\b/g,
  ];
  for (const pattern of dependencies) for (const { name } of references(clean, pattern)) {
    if (!BUNDLED_SKILLS.includes(name)) return { code: "unknown-skill", reference: name };
  }
  // One instruction can list several history tools. A negation applies
  // to the entire list, not only to the name before the first comma.
  const history = /\b(?:through|via|mit|with)\s+(history_[a-z0-9_]{1,50}(?:,?\s+(?:(?:or|and|und|oder)\s+)?history_[a-z0-9_]{1,50}){0,7})\b/g;
  for (const { name } of references(clean, history)) {
    for (const tool of name.match(/history_[a-z0-9_]+/g))
      if (!operations.has(tool) && !inputNames.has(tool)) return { code: "unknown-tool", tool };
  }
  const commands = [
    /\b([a-z][a-z0-9_]{1,62}),?\s+(?:(?:with|mit)\s+)?view\s*=\s*["']?([a-z][a-z0-9_]{0,62})\b/g,
    /\b(?:[Cc]all|[Ii]nvoke|[Tt]ool|[Ww]erkzeug|[Rr]ufe)\s+([a-z][a-z0-9_]{1,62})\b/g,
    /\b(?:[Uu]se|[Nn]utze|[Vv]erwende|[Ii]n|with|focused|then|[Pp]review)\s+((?:get|update|inspect|record|apply|submit|read|list|save|suggest|stage)_[a-z0-9_]{1,50})\b/g,
    /^[ \t]*[-*]\s+(history_[a-z0-9_]{1,50})\s*:/gm,
  ];
  for (const pattern of commands) for (const { name: tool, view } of references(clean, pattern)) {
    if (!tool.includes("_")) continue;
    const operation = operations.get(tool);
    if (!operation && inputNames.has(tool)) continue;
    if (!operation) return { code: "unknown-tool", tool };
    if (!view) continue;
    const field = operation.input.properties?.view;
    if (!field || field.enum && !field.enum.includes(view) || field.const && field.const !== view)
      return { code: "unknown-view", tool, view };
  }
}

function inspect(dir, skill, loaded, operations) {
  try {
    const installed = loadBundledSkill(skill, dir);
    const problem = incompatible(installed.body, operations);
    if (problem) return problem;
    if (loaded) {
      const current = loaded.find(entry => entry.name === skill);
      if (current?.files.size !== installed.files.size ||
          [...installed.files].some(([uri, file]) => current.files.get(uri)?.digest !== file.digest))
        return { code: "skill-reload" };
    }
  } catch (error) {
    // Parse errors may include arbitrary text from a broken file, OS errors paths.
    return { code: error.code === "ENOENT" ? "skill-missing" : "skill-invalid" };
  }
}

export function checkBundledSkills({ dir, loaded = loadedNativeSkills(), operations = tools } = {}) {
  return BUNDLED_SKILLS.flatMap(skill => {
    const problem = inspect(dir, skill, loaded, operations);
    return problem ? [{ ...problem, skill }] : [];
  });
}

export function assistantChecks(db) {
  const disabled = skillsOn() ? [] : [{ code: "skills-off" }];
  return { issues: [...disabled, ...checkBundledSkills(), ...assistantSkillIssues(), ...db.read(() => toolIssues(db))] };
}
