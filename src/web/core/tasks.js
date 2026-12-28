// The topics of the tasks in the open project, and how changes to them are saved.
import { assignmentOf as assigned, taskTopics } from "../../shared/task-topics.mjs";
import { createOnce } from "./api.js";
import { t } from "./i18n.js";
import { S, item, reload } from "./model.js";

const byId = { get: item };
/** The task and the topic a link brings together, or null. */
export const assignmentOf = (link) => assigned(link, byId);
/** task → the numbers of its topics, for one pass over the project. */
export const assignments = () => taskTopics(S.data.items, S.data.links);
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
