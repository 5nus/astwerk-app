// Short, literal evidence for the board. Compare the stored versions, never
// two excerpts that might have ended before the first difference.
import { summaryOf } from "../shared/descriptions.mjs";
import { prefix } from "../shared/unicode.mjs";
import { identifier } from "./values.mjs";
import { UserError } from "./errors.mjs";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const start = (value, at) => at <= 0 ? 0 : at >= value.length ? value.length : graphemes.segment(value).containing(at).index;
// Trim the outer context to words, unless that would lose most of it.
// For a long replacement show both ends, including a second, distant edit.
function first(value, size) {
  const part = prefix(value, size), boundary = part.search(/\s+\S*$/u);
  return boundary >= size / 2 && !/^\s/u.test(value.slice(part.length)) ? part.slice(0, boundary) : part;
}
function last(value, size) {
  const offset = value.length - size;
  if (offset <= 0) return value;
  const { index, segment } = graphemes.segment(value).containing(offset);
  const part = value.slice(index === offset ? index : index + segment.length), boundary = part.search(/\s/u);
  return boundary > 0 && boundary <= size / 2 && !/\s/u.test(value.at(-part.length - 1)) ? part.slice(boundary) : part;
}
const sample = value => value.length <= 110 ? value : first(value, 54) + "…" + last(value, 54);
const word = char => !!char && /[\p{L}\p{M}\p{N}]/u.test(char);

/** A single changed span with a few words of context. Expand the two edges
 * to whole words where possible. Work stays linear for long documents. */
export function textChange(before, after) {
  if (before === after) return null;
  let left = 0, right = 0;
  const length = Math.min(before.length, after.length);
  while (left < length && before[left] === after[left]) left++;
  while (right < length - left && before[before.length - right - 1] === after[after.length - right - 1]) right++;
  const minLeft = left - 24, minRight = right - 24;
  while (left > minLeft && left && word(before[left - 1]) && (word(before[left]) || word(after[left]))) left--;
  while (right > minRight && right && word(before.at(-right)) && (word(before.at(-right - 1)) || word(after.at(-right - 1)))) right--;
  left = Math.min(start(before, left), start(after, left));
  const tail = value => {
    if (!right || right === value.length) return right;
    const { index, segment } = graphemes.segment(value).containing(value.length - right - 1);
    return value.length - index - segment.length;
  };
  right = Math.min(tail(before), tail(after));
  const context = before.slice(0, left);
  return {
    leading: left > 48 ? "…" + last(context, 48) : context,
    removed: sample(before.slice(left, before.length - right)),
    added: sample(after.slice(left, after.length - right)),
    trailing: right > 48 ? first(after.slice(-right), 48) + "…" : right ? after.slice(-right) : "",
  };
}

/** Read one pair at a time. Even a batch of large files never materializes
 * all the original texts together in memory or sends them to the browser. */
export function previewOf(db, project, before, after, fields) {
  const result = {};
  if (!after) return result;
  if (before && fields.includes("body")) {
    const body = id => db.get("SELECT json_extract(json, '$.body') AS body FROM history_objects WHERE project_id = ? AND id = ?", project, id)?.body;
    const old = body(before), current = body(after);
    if (typeof old === "string" && typeof current === "string") result.preview = textChange(old, current);
  }
  if (!before || fields.includes("metadata")) {
    const summary = id => {
      const row = db.get(`SELECT json_extract(json, '$.metadata') AS metadata, json_extract(json, '$.title') AS title, json_extract(json, '$.fileName') AS fileName
        FROM history_objects WHERE project_id = ? AND id = ? AND (json_extract(json,'$.kind') = 'document' OR json_extract(json,'$.file') IS NOT NULL)`, project, id);
      return row?.metadata ? summaryOf({ ...row, metadata: JSON.parse(row.metadata) })?.value ?? "" : "";
    };
    const previous = before ? summary(before) : "", current = summary(after);
    if (previous !== current) result.summaryPreview = textChange(previous, current);
  }
  return result;
}

/** One bounded page of entries awaiting review. Prefer the actual actor of
 * the edit over the original author, even after a later edit by the owner. */
export function reviewChanges(db, project, ids) {
  if (ids.length > 24) throw new UserError("Bitte höchstens 24 Einträge auf einmal vergleichen.");
  const rows = db.all(`SELECT i.id, c.version, c.at, c.actors, c.op, c.kind, c.fields, c.detail, c.before_object, c.after_object,
      EXISTS (SELECT 1 FROM history_changes newer WHERE newer.project_id = i.project_id AND newer.item_id = i.id
        AND newer.version > c.version AND newer.after_object IS NOT NULL) AS later,
      CASE WHEN c.op IN ('created','restored') THEN (SELECT substr(json_extract(json,'$.body'), 1, 180) FROM history_objects
        WHERE id = c.after_object AND project_id = i.project_id) END AS excerpt,
      (SELECT json_object('reason',json_extract(e.data,'$.reason'),'check',json_extract(e.data,'$.visionCheck')) FROM history_events e WHERE e.project_id = i.project_id AND e.version = c.version
        AND e.changed = 1 AND json_extract(e.data,'$.contentChanged') = 1 ORDER BY e.id DESC LIMIT 1) AS evidence
    FROM items i JOIN history_changes c ON c.id = (
      SELECT h.id FROM history_changes h WHERE h.project_id = i.project_id AND h.item_id = i.id
        AND h.after_object IS NOT NULL AND (h.actors <> '["Du"]' OR h.op = 'created')
        ORDER BY h.version DESC, h.id DESC LIMIT 1)
    WHERE i.project_id = ? AND i.deleted IS NULL AND i.review = 1 AND i.id IN (SELECT value FROM json_each(?))`,
  project, JSON.stringify(ids.map(id => identifier(id))));
  return rows.map(({ before_object, after_object, actors, fields, detail, evidence, ...row }) => {
    fields = JSON.parse(fields);
    return { ...row, ...JSON.parse(evidence), fields, actors: JSON.parse(actors), detail: JSON.parse(detail),
      ...previewOf(db, project, before_object, after_object, fields) };
  });
}
