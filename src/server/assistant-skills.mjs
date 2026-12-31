// Private to the opt-in board assistant. Share the file format with MCP, never
// the catalogue, skill selection or delivery channels. Load each rule when needed.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { UserError } from "./errors.mjs";
import { ASSISTANT_DIR, loadSkill } from "./skills.mjs";

const names = {
  observe:"board-observe",
  review:"board-review",
  ideas:"board-ideas",
  decisions:"board-decisions",
  calendar:"board-calendar",
};

function read(name) {
  try {
    const folder = join(ASSISTANT_DIR, name);
    if (!lstatSync(ASSISTANT_DIR).isDirectory() || !lstatSync(folder).isDirectory()) throw new Error();
    const { body } = loadSkill(folder, { origin: "assistant" });
    if (!body.trim() || body.length > 4500 || body.includes("\0") || body.includes("�")) throw new Error();
    return body.trim();
  } catch {
    throw new UserError("Der Projektassistent konnte seine Skills nicht laden. Prüfe „KI-Werkzeuge und Skills“.", 503);
  }
}

export function assistantSkills(ideas = false) {
  let calendar;
  return {
    observe:read(names.observe),
    review:read(names.review) + (ideas ? "\n" + read(names.ideas) : ""),
    decisions:() => read(names.decisions),
    calendar:() => calendar ??= read(names.calendar),
  };
}

export function assistantSkillIssues() {
  return Object.values(names).flatMap(skill => {
    try { read(skill); return []; }
    catch { return [{ code:"assistant-skill-invalid", skill }]; }
  });
}
