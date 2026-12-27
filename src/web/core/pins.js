// Bookmarks and recently opened entries, kept in this browser per project.
// Each is remembered with its creation time: a number that an import or a
// restore gave to another entry does not light up a stranger.
import { scoped, stored } from "./config.js";
import { S, item } from "./model.js";

const RECENT = 8;
const nameOf = (list) => scoped(`astwerk:${list}:${S.data?.project.id}`);
const read = (list) => { const marks = stored.read(nameOf(list), []); return Array.isArray(marks) ? marks : []; };
const entries = (list) => (S.data ? read(list).filter((mark) => item(mark?.id)?.created === mark?.created && mark).map(({ id }) => item(id)) : []);
const without = (list, id) => read(list).filter((mark) => mark?.id !== id);
const mark = ({ id, created }) => ({ id, created });

export const pinned = () => entries("pins");
export const recent = () => entries("recent");
export const isPinned = (id) => pinned().some((entry) => entry.id === Number(id));

/** Pins or unpins; a new pin goes to the end, so the others stay where they were. */
export function togglePin(id) {
  const entry = item(id), on = !!entry && !isPinned(entry.id);
  if (entry) stored.write(nameOf("pins"), [...without("pins", entry.id), ...(on ? [mark(entry)] : [])]);
  return on;
}
export function remember(id) {
  const entry = item(id), [last] = read("recent");
  if (entry && (last?.id !== entry.id || last.created !== entry.created)) stored.write(nameOf("recent"), [mark(entry), ...without("recent", entry.id)].slice(0, RECENT));
}
