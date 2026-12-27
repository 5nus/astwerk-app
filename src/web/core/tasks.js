// Which topics a task belongs to: the one it is filed under and every one it
// is linked with. AI apps assign with an ordinary link, and export, rights and
// deletion treat it as one. The folders of the to-do list are separate.
import { createOnce } from "./api.js";
import { t } from "./i18n.js";
import { S, isTopic, item, reload } from "./model.js";

/** The task and the topic a link brings together, or nothing. */
export function assignmentOf({ relation, from, to }) {
  const ends = [item(from), item(to)], task = ends.find((entry) => entry?.kind === "task"), topic = ends.find(isTopic);
  return relation === "relates" && task && topic ? { task, topic } : null;
}
/** task → the numbers of its topics, for one pass over the project. */
export function assignments() {
  const map = new Map(), add = (task, topic) => { if (!map.has(task)) map.set(task, new Set()); map.get(task).add(topic); };
  for (const { id, kind, parent } of S.data.items) if (kind === "task" && isTopic(item(parent))) add(id, parent);
  for (const link of S.data.links) { const found = assignmentOf(link); if (found) add(found.task.id, found.topic.id); }
  return map;
}
export const topicsOfTask = (id) => [...assignments().get(Number(id)) ?? []].map(item);
/** The tasks of exactly this topic, not those of its subtopics. */
export function tasksOfTopic(id) {
  const map = assignments();
  return S.data.items.filter((entry) => entry.kind === "task" && map.get(entry.id)?.has(Number(id)));
}
export function unassignedTasks() {
  const map = assignments();
  return S.data.items.filter(({ id, kind }) => kind === "task" && !map.has(id));
}

/** Capture the revision when the choices are drawn. A refresh while the
 * dialog is open, including after a conflict, must not advance this basis. */
export function todoSaver() {
  const { project: { id, rev }, generation } = S.data;
  const here = () => id === S.data?.project.id && generation === S.data.generation;
  return async (operations, then) => {
    if (!operations.length) return;
    if (!here()) throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
    try {
      const answer = await createOnce("PUT", `/api/projects/${id}/todos`, { operations, expected_revision: rev });
      if (here()) await then?.(answer);
    } finally { if (here()) await reload(); }
  };
}
