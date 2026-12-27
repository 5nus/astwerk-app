// Which areas of the whiteboard and modules of the control center are shown.
// What holds something always shows; hiding only takes an empty one away.
export const AREAS = ["todo", "sources", "documents", "temporary", "suggestions", "skills", "journal", "review", "work"];
/** Projects from before the choice existed keep showing these while they are empty. */
const FORMERLY = ["todo", "sources", "documents", "temporary", "journal", "review", "work"];

/** `config`: { demand, on, off, skills } as the project stores it. */
export function areaShown({ demand = false, on = [], off = [], skills = false } = {}, area, filled) {
  if (filled) return true;
  if (area === "skills") return !!skills;
  return on.includes(area) || (!demand && !off.includes(area) && FORMERLY.includes(area));
}
