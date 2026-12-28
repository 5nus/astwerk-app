// Which topics a task belongs to: the one it is filed under and every one an
// ordinary link (relates) joins it with, in either direction. Assigning a task
// in the app makes such a link, and so do AI applications. What a person sees
// at a branch, what a search covers, what an AI application reads there and
// how the inbox is filed follow this one rule. The folders of the to-do list
// are separate.
export function taskTopics(items, links) {
  const index = new Map(items.map(item => [item.id, item])), topics = new Map();
  function add(task, topic) {
    if (index.get(task)?.kind !== "task" || index.get(topic)?.kind !== "topic") return;
    if (!topics.has(task)) topics.set(task, new Set());
    topics.get(task).add(topic);
  }
  for (const { id, parent, kind } of items) if (kind === "task") add(id, parent);
  for (const { from, to, relation } of links) if (relation === "relates") { add(from, to); add(to, from); }
  return topics;
}
/** The task and the topic a link brings together, or null. `byId` finds an entry by its number. */
export function assignmentOf({ relation, from, to }, byId) {
  const ends = [byId.get(from), byId.get(to)], task = ends.find((entry) => entry?.kind === "task"), topic = ends.find((entry) => entry?.kind === "topic");
  return relation === "relates" && task && topic ? { task, topic } : null;
}
/** Every entry at these topics: what stands below them, the tasks assigned to them, and what stands below those. `below`: entry → its children. */
export function entriesAt(roots, topics, below, belongs = (own, ids) => own.some((topic) => ids.has(topic))) {
  // Iterating a set visits what is added meanwhile, and each entry only once.
  const grow = (ids) => { for (const id of ids) for (const child of below.get(id) ?? []) ids.add(child.id); return ids; };
  const ids = grow(new Set(roots));
  return ids.size ? grow(ids.union(new Set([...topics].filter(([, own]) => belongs([...own], ids)).map(([task]) => task)))) : ids;
}

// The server reserves @ for references, so these display IDs cannot be
// confused with saved folders. Only the latter may be used for filing.
export const topicFolder = id => `@topic:${id}`;
export const folderTopic = id => id?.startsWith("@topic:") ? Number(id.slice(7)) : null;

/** Tasks with an explicit filing keep it. For the others, show the paths
 * to their topics. Entries arrive in tree order below the current scope.
 * null is the first column, including the scoped topic's own tasks. */
export function taskFolders(tasks, entries, root, assigned, { folders, assignments }, topicLabel) {
  const nearest = new Map(), topics = new Map(), needed = new Set(), places = new Map(), list = [];
  if (root !== null) nearest.set(root, null);
  for (const { id, parent, kind, title } of entries) {
    const above = nearest.get(parent) ?? null;
    if (kind === "topic") {
      const folder = topicFolder(id);
      topics.set(folder, { id: folder, topic: id, name: title, parent: above });
      nearest.set(id, folder);
    } else nearest.set(id, above);
  }
  for (const task of tasks) {
    const { id } = task, paths = new Set();
    for (const topic of assigned.get(id) ?? []) if (nearest.has(topic)) paths.add(nearest.get(topic));
    const direct = nearest.get(id);
    if (direct !== undefined && (direct !== null || !paths.size)) paths.add(direct);
    if (root !== null && !paths.size) continue;
    list.push(task);
    if (assignments[id]?.length || !paths.size) continue;
    places.set(id, [...paths]);
    for (let at of paths) while (at !== null && !needed.has(at)) {
      needed.add(at);
      at = topics.get(at).parent;
    }
  }
  const automatic = [...topics.values()].filter(folder => needed.has(folder.id));
  // A partial filing can leave a topic and a saved folder with the same
  // name. Distinguish the generated labels without touching saved folders.
  const all = [...folders, ...automatic];
  const siblings = Map.groupBy(all, ({ parent, name }) => (parent ?? "") + "/" + name.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase());
  for (const group of siblings.values()) if (group.length > 1) {
    const derived = group.filter(folder => folder.topic);
    for (const folder of derived) folder.name += derived.length > 1 ? ` · ${topicLabel} #${folder.topic}` : ` · ${topicLabel}`;
  }
  const of = id => assignments[id]?.length ? assignments[id] : places.get(id) ?? [null];
  return { list, folders: all, of };
}
