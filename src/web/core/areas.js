// Which areas of the whiteboard and the control center show. Most projects
// need few of them; what holds something always shows.
import { areaShown } from "../../shared/areas.mjs";
import { S } from "./model.js";

/** What an area holds, as far as this page knows. */
export function areaHolds(key) {
  const { items, todos, review } = S.data;
  switch (key) {
    case "todo": return items.some(({ kind }) => kind === "task") || !!todos?.folders.length;
    case "sources": return items.some(({ kind, file }) => kind === "source" && !file);
    case "documents": return items.some(({ kind, file }) => kind === "document" || (file && kind !== "topic" && kind !== "task"));
    case "temporary": return !!S.temporary?.items.length;
    case "suggestions": return !!review?.suggestions?.some(({ status }) => status === "open" || status === "later");
    default: return false;
  }
}
/** The server decides about the modules of the control center. */
const moduleState = (key) => { const { modules = {}, filled = [] } = S.data.areas ?? {}; return key in modules ? { on: modules[key], held: filled.includes(key) } : null; };
export const shows = (key, holds = areaHolds(key)) => moduleState(key)?.on ?? areaShown(S.data.areas, key, holds);
/** An area that holds something cannot be hidden. */
export const areaHeld = (key) => moduleState(key)?.held ?? areaHolds(key);
