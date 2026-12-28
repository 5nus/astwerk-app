import { branches } from "../../shared/tree.mjs";

/** Tasks immediately inside each folder and progress including its descendants.
 * A task may appear in several places. Count it once per ancestor, with completion
 * and outstanding review independent of one another. */
export function taskIndex(list, { children, of }) {
  const tasks = new Map(), progress = new Map();
  const add = (id, done, total, pending) => {
    const [before, count, unseen] = progress.get(id) ?? [0, 0, 0];
    progress.set(id, [before + done, count + total, unseen + pending]);
  };
  const several = [], parents = new Map();
  for (const task of list) {
    const places = of(task.id);
    for (const id of places) tasks.set(id, tasks.get(id) ?? []).get(id).push(task);
    if (places.length === 1) add(places[0], Number(task.status === "done"), 1, Number(!!task.review));
    else if (places.length) several.push({ task, places });
  }
  // Roll counts up once. A task in several branches only counts once for a common ancestor.
  for (const { entry, parent } of [...branches(children)].reverse()) {
    if (several.length) parents.set(entry.id, parent);
    if (parent != null && progress.has(entry.id)) add(parent, ...progress.get(entry.id));
  }
  for (const { task, places } of several) {
    const seen = new Set();
    for (let id of places) while (id != null && !seen.has(id)) {
      seen.add(id);
      add(id, Number(task.status === "done"), 1, Number(!!task.review));
      id = parents.get(id);
    }
  }
  return { tasks, progress };
}

/** Keep matching paths and empty folders available for a first task.
 * Only folders occupied exclusively by tasks from other branches drop out. */
export function matchingFolders(index, assignments, progress) {
  const visible = new Set(progress.keys()), occupied = new Set(Object.values(assignments).flat());
  for (const { parent } of index.values()) occupied.add(parent);
  for (const id of index.keys()) {
    if (occupied.has(id)) continue;
    for (let at = id; at != null && !visible.has(at); at = index.get(at).parent) visible.add(at);
  }
  return visible;
}
