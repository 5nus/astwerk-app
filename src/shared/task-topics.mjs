// A to-do may have a topic as its parent, a link in either direction, or both.
// Filing uses the same membership as the board, including multiple topics.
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
