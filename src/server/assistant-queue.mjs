// The inbox queue is local to this data folder and approval. It contains
// only item IDs and the start of imported text, never the texts themselves.
export const grantPath = id => `$.filing."${id}"`;
export const epoch = (db, id) => db.get("SELECT json_extract(state,'$.epoch') AS n FROM project_reviews WHERE project_id = ?", id)?.n ?? 0;
/** A new result can be worth showing even if the project revision did not
 * change. The board poll needs no titles, excerpts, IDs or undo credentials. */
export function filingNotice(db, id) {
  const raw = db.get(`SELECT json_extract(a.settings, ?) AS data FROM assistant_config a
    JOIN assistant_state s ON s.project_id = ? JOIN projects p ON p.id = s.project_id
    WHERE s.enabled = 1 AND p.ai_access = 'write' AND p.archived_at IS NULL AND p.trashed_at IS NULL`, grantPath(id), id)?.data;
  if (!raw) return;
  const { epoch: allowed, last, errorAt } = JSON.parse(raw);
  if (allowed !== epoch(db, id)) return;
  if (errorAt) return { at: errorAt, failed: true };
  if (last) return { at: last.at, created: last.created, filed: last.filed };
}
export function saveGrant(db, id, grant, step = 0) {
  if (grant) db.run("UPDATE assistant_config SET settings = json_set(settings, ?, json(?)), generation = generation + ?",
    grantPath(id), JSON.stringify(grant), step);
  else db.run("UPDATE assistant_config SET settings = json_remove(settings, ?), generation = generation + ?", grantPath(id), step);
}

/** Called inside the same transaction that writes the changes. A real upload
 * is marked by its importer. Copies, undo and edits are not new uploads. */
export function queueChanges(db, id, info) {
  const raw = db.get("SELECT json_extract(settings, ?) AS grantData FROM assistant_config", grantPath(id))?.grantData;
  if (!raw) return;
  if (!info.changes) return saveGrant(db, id, null); // project purged
  const grant = JSON.parse(raw);
  if (grant.epoch !== epoch(db, id)) return saveGrant(db, id, null);
  const { tasks, uploads } = grant;
  const files = new Map(info.lines.filter(line => line.upload).map(line => [line.item, line.skip ?? 0]));
  const removed = new Set();
  for (const { op, item, fields, detail } of info.changes) {
    if (op === "unlinked" && detail.relation === "relates") {
      for (const [task, topic] of [[detail.from, detail.to], [detail.to, detail.from]]) {
        if (tasks[task] && db.get("SELECT 1 FROM items WHERE id = ? AND project_id = ? AND kind = 'topic'", topic, id)) removed.add(task);
      }
    }
    if (!item) continue;
    if (op === "deleted") { delete tasks[item.id]; delete uploads[item.id]; continue; }
    if (item.kind === "task" && item.status !== "done") {
      if (op === "created" || fields?.includes("kind")) tasks[item.id] = true;
      if (detail?.parent?.from != null) removed.add(item.id);
    } else delete tasks[item.id];
    // An intervening text edit or replacement invalidates the old source.
    if (fields?.includes("file") || (!item.file && fields?.includes("body"))) delete uploads[item.id];
    if (files.has(item.id)) uploads[item.id] = files.get(item.id);
  }
  // A person who just removed the last topic must not see the same topic
  // reappear on the next pass. A remaining topic is still valid for filing.
  for (const task of removed) {
    if (tasks[task] && !db.get(`SELECT 1 FROM items t JOIN items p ON p.project_id = t.project_id
      WHERE t.id = ? AND t.project_id = ? AND p.kind = 'topic' AND p.deleted IS NULL AND (p.id = t.parent_id OR EXISTS
      (SELECT 1 FROM links WHERE relation = 'relates' AND ((from_id = t.id AND to_id = p.id) OR (to_id = t.id AND from_id = p.id))))`, task, id))
      delete tasks[task];
  }
  // Explicitly clearing a task's folder assignments also counts as a choice.
  for (const { filed, undone } of info.lines) {
    if (filed) delete tasks[filed];
    if (undone && grant.last?.undo_token === undone) delete grant.last;
  }
  if (JSON.stringify(grant) !== raw) saveGrant(db, id, grant);
}
