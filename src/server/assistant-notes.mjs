// The immutable text lives with the project. Its sources can change independently.
// Keep all absolute item IDs in refs, the field remapped during account transfer.
import { createHash } from "node:crypto";

// Changing the visible notes must not bump the project revision and cause
// another analysis. Other windows can compare this opaque value instead.
// Include the revision checked against, so even a late response about an
// older vision or grant can be recognised. No note or source text is read.
export function inkRevision(s, project, revision) {
  const rows = s.all(`SELECT id,created_at,x,y,(SELECT generation FROM assistant_config) AS generation
    FROM assistant_ink WHERE project_id=? AND status='visible' ORDER BY id DESC`, project);
  return rows.length ? createHash("sha256").update(JSON.stringify([revision,rows])).digest("base64url") : null;
}

function basis(items, links, vision) {
  const sources = items.map(i => [i.kind, i.title, i.originalBody ?? i.body, i.status,
    i.file, i.fileName, i.mime, i.url, i.certainty]);
  // Only connections between cited sources can justify a new finding. Use
  // relative positions so renumbering items during a transfer is harmless.
  const positions = new Map(items.map((item, index) => [item.id, index]));
  const edges = links.filter(l => positions.has(l.from) && positions.has(l.to))
    .map(l => [positions.get(l.from), positions.get(l.to), l.relation]).sort();
  return createHash("sha256").update(JSON.stringify([sources, edges, vision])).digest("hex");
}

function current(s, project, refs, vision) {
  const items = refs.map(id => s.get(`SELECT id,kind,title,body,status,file,file_name AS fileName,mime,url,certainty,item_revision
    FROM items WHERE project_id=? AND id=? AND deleted IS NULL`, project, id));
  if (items.some(item => !item)) return {};
  const links = refs.length < 2 ? [] : s.all(`SELECT from_id AS "from",to_id AS "to",relation FROM links
    WHERE project_id=? AND from_id IN (SELECT value FROM json_each(?))
    AND to_id IN (SELECT value FROM json_each(?))`, project, JSON.stringify(refs), JSON.stringify(refs));
  const goal = vision ? s.get("SELECT vision FROM projects WHERE id=?", project).vision : null;
  return { hash:basis(items, links, goal), revisions:items.map(item => item.item_revision) };
}

// Check on the same transaction as the insert. Reordering, review flags,
// restoring a backup and edits to unrelated entries do not invalidate a note.
export function encodeCurrent(s, project, snapshot, { kind, observation, action, refs, vision, noPrimary }, proof) {
  const items = refs.map(id => snapshot.items.find(i => i.id === id));
  const hash = basis(items, snapshot.checkpoint.links, vision ? snapshot.vision : null);
  if (current(s, project, refs, vision).hash !== hash) return null;
  return JSON.stringify({ format:"astwerk-ink/1", kind, observation, action, hash, vision, proof, noPrimary });
}

// Text written before structured notes remains readable. Neither the original
// evidence nor other model output is stored alongside the two sentences.
export function decodeNote(text) {
  if (text.startsWith('{"format":"astwerk-ink/1",')) {
    try {
      const { kind, observation, action, hash, vision, proof, noPrimary } = JSON.parse(text);
      if (["conflict", "error", "idea"].includes(kind) && typeof vision === "boolean" &&
          /^[a-f0-9]{64}$/.test(hash) && [observation, action].every(v => typeof v === "string"))
        return { kind, observation, action, hash, vision, proof, noPrimary:noPrimary === true, text:[observation, action].join(" ") };
    } catch { /* Older free text can start with anything. */ }
  }
  return { text };
}

export function notes(s, project, { history = false, verify = false } = {}) {
  return s.all(`SELECT id,text,refs,created_at AS createdAt,status,x,y FROM assistant_ink WHERE project_id=?
    ${history ? "" : "AND status='visible'"} ORDER BY id DESC`, project)
    .map(row => {
      const { hash, proof, ...content } = decodeNote(row.text);
      const refs = JSON.parse(row.refs);
      const note = { ...row, ...content, refs };
      if (history) return { ...note, proof };
      if (!hash) return note;
      if (!verify) return { ...note, unchecked:true };
      const source = current(s, project, refs, note.vision);
      return { ...note, stale:hash !== source.hash, revisions:source.revisions };
    });
}
