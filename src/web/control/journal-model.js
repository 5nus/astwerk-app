// What the record of a project says, for the log and for the journal: its
// events page by page, those that belong together as one entry, and every
// change as a sentence. Who or why stays unknown where nobody recorded it.
import { formatNumber, html, kindLabel, msg, relationLabel, rich, stateLabel, t, tc, tn } from "../core.js";

// ── Reading ─────────────────────────────────────────────────

export const query = (fields) => new URLSearchParams(Object.entries(fields).filter(([, value]) => value));
/** A choice among [value, text] pairs. */
export const choice = (name, label, options, chosen) => html`<select ${name} aria-label="${label}">${options.map(([value, text]) => html`<option value="${value}" ${value === chosen && "selected"}>${text}</option>`)}</select>`;

/**
 * Events, newest first, as far as they were read: `ask(before)` fetches a page, `took(page, older)` hears of it, `show()` draws.
 * The newest page read again keeps the older ones, unless something is missing in between.
 */
export function feed(ask, took, show) {
  let turn = 0, seen;
  const list = {
    events: null, next: null, busy: null, failed: null,
    async read(older = false) {
      if (older && list.busy) return;
      const mine = ++turn, known = list.events ?? [];
      list.busy = older ? "older" : "newest";
      show();
      try {
        const page = await ask(older ? list.next : null), { events, next_before: next } = page, last = events.at(-1)?.id;
        // Something else was asked for meanwhile.
        if (mine !== turn) return;
        const rest = !older && next && known[0]?.id >= last ? known.filter(({ id }) => id < last) : [];
        list.events = [...(older ? known : []), ...events, ...rest];
        if (!rest.length) list.next = next;
        list.failed = null;
        took(page, older);
      } catch ({ message }) {
        if (mine !== turn) return;
        list.failed = { older, message };
      }
      list.busy = null;
      show();
    },
    /** Another selection keeps nothing of the last one. */
    restart() { Object.assign(list, { events: null, next: null, failed: null }); return list.read(); },
    /** Reads again once `state` differs. */
    follow(state) { if (state !== seen && !list.busy) { seen = state; list.read(); } },
  };
  return list;
}

// ── Entries ─────────────────────────────────────────────────

/** The calendar day of a moment where the person is: 2026-12-25. */
export function dayKey(at) {
  const day = new Date(at);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}
const MINUTE = 60_000, why = ({ purpose, reason }) => [purpose, reason].filter(Boolean).join(" – ");
/** What has to be alike in events that are told as one. What came of a conversation or was written into the journal stands alone. */
const setting = ({ id, outcomeNote, journal, at, channel, actor, client, changed, outcome, contentChanged }) => (outcomeNote || journal ? id : [dayKey(at), channel, actor, client, changed, outcome, contentChanged].join());

/** Whether an event goes on with what the `later` one tells. Only clear cases do. */
function continues(event, later, versions) {
  if (setting(event) !== setting(later)) return false;
  // The history has merged a run of saves into one version.
  if (event.contentChanged && event.version && event.version === later.version) return true;
  const gap = Date.parse(later.at) - Date.parse(event.at), entries = ({ version }) => [...new Set(versions[version]?.changes.map(({ item }) => item))].sort().join();
  if (why(event) && why(event) === why(later)) return gap <= 30 * MINUTE;
  return event.channel === "board" && event.contentChanged && gap <= 10 * MINUTE && entries(event) !== "" && entries(event) === entries(later);
}
/**
 * Adds events, newest first, to the `days` of a record: { day, groups: [{ events, changes, total }] }.
 * A version that several events share is told once, with the newest of them; `total` counts what it lists no more.
 */
export function enter(events, { days, versions, told }) {
  for (const event of events) {
    const day = dayKey(event.at), version = event.contentChanged && versions[event.version];
    let group = days.at(-1)?.groups.at(-1);
    if (!group || !continues(event, group.events.at(-1), versions)) {
      if (days.at(-1)?.day !== day) days.push({ day, groups: [] });
      days.at(-1).groups.push(group = { events: [], changes: [], total: 0 });
    }
    group.events.push(event);
    if (!version || told.has(event.version)) continue;
    told.add(event.version);
    group.changes.push(...version.changes);
    group.total += version.total;
  }
}
/** What the agents said they were doing, each once. */
export const reasons = (events) => [...new Set(events.map(why).filter(Boolean))];
/** The entries that were only read, and how many. The record names just the first ones of each access. */
export function readBy(events) {
  const ids = [...new Set(events.flatMap(({ items = [] }) => items))], cut = events.filter(({ items = [], itemCount = 0 }) => itemCount > items.length), count = Math.max(ids.length, ...cut.map(({ itemCount }) => itemCount));
  return { ids, cut: cut.length > 0, said: count > 0 && (cut.length && events.length > 1 ? t("At least {count} entries affected", { count }) : tn(count, "{n} entry affected", "{n} entries affected")) };
}

// ── Names ───────────────────────────────────────────────────

/** The person at the board is recorded as "Du". */
export const actorName = (name) => (name === "Du" ? t("You") : name);

const OPERATION = {
  search: msg("Project search"), get_item: msg("Entry read"), get_briefing: msg("Briefing read"), inspect_project: msg("Project inspected"), project_context: msg("Project context read"), list_files: msg("File list read"),
  read_files: msg("Files read"), list_projects: msg("Project list retrieved"), get_workspace_layout: msg("Project layout read"), organize_workspace: msg("Projects arranged"), history_versions: msg("Version list read"),
  history_changes: msg("Change index read"), history_item: msg("Versions of an entry read"), history_snapshot: msg("Earlier project state read"), history_compare: msg("Project states compared"), "resources/list": msg("Resources listed"),
  add_items: msg("Entries added"), update_item: msg("Entry updated"), link_items: msg("Entries linked"), apply_project_changes: msg("Change set"), undo_project_changes: msg("Change set undone"), suggest_outline: msg("Outline suggested"), capture_text: msg("Text captured"),
  record_project_outcome: msg("Conversation outcomes"), stage_upload: msg("Upload prepared"), create_project: msg("Project created"), trash_project: msg("Project archived"),
  manage_project: msg("Project managed"), update_vision: msg("Vision updated"), board: msg("Edit on the board"), legacy_log: msg("Older log entry"),
};
/** The others are called by what they are about. */
const ABOUT = [[/^save_(?:(?:mcp|chat)_)?files$/, msg("Files saved")], [/journal/, msg("Project journal")], [/review/, msg("Project review")], [/outcome/, msg("Conversation outcomes")], [/rules/, msg("Working rules")], [/_area/, msg("Areas")], [/task/, msg("Tasks")],
  [/template/, msg("Templates")], [/temporary/, msg("Temporary")], [/duplicates/, msg("Duplicates")], [/filing/, msg("Filing suggestions")]];
/** A category is useful in a headline. In the technical details it can hide which operation ran. */
export function operationName(name, precise = false) {
  if (Object.hasOwn(OPERATION, name)) return t(OPERATION[name]);
  const category = !precise && ABOUT.find(([part]) => part.test(name));
  return category ? t(category[1]) : name;
}

const FIELD = {
  certainty: msg("Assessment"), successor: msg("Successor"), bibliography: msg("Source details"), metadata: msg("Fields"), title: msg("Title"), body: msg("Text"), parent: msg("Location"), url: msg("Address"),
  file: msg("File"), fileName: msg("File name"), status: msg("Status"), kind: msg("Kind"), position: msg("Order"), origin: msg("Origin"), mime: msg("File type"),
};
export const fieldName = (name) => t(FIELD[name] ?? name);

/** What came of a conversation and how far it had got, as earlier records say it. */
const OUTCOME = { discussion: msg("Discussion"), proposal: msg("Proposal"), assumption: msg("Assumption"), blocker: msg("Blocker"), resolution: msg("Clarification"), work: msg("Work") };
const STAGE = { discussed: msg("discussed"), proposed: msg("proposed"), decided: msg("decided"), planned: msg("planned"), implemented: msg("implemented"), verified: msg("Checked") };
export const outcomeName = (kind) => (OUTCOME[kind] ? t(OUTCOME[kind]) : kindLabel(kind));
export const stageName = (stage) => t(STAGE[stage] ?? stage);

// ── Sentences ───────────────────────────────────────────────

// Keep unchanged phrases between nearby edits readable. Match whole word
// segments only inside the small previews, never across a full document.
const words = new Intl.Segmenter(undefined, { granularity: "word" });
export function editSpans(removed, added, depth = 0) {
  const pair = [{ removed, added }];
  if (!removed || !added || depth === 2 || Math.max(removed.length, added.length) > 110) return pair;
  const next = [...words.segment(added)], lengths = new Uint8Array(next.length + 1);
  let best = 0, oldEnd, newEnd;
  // Length of the shared phrase ending here, counted in string offsets.
  for (const { index, segment } of words.segment(removed)) for (let j = next.length; j > 0; j--) {
    lengths[j] = segment === next[j - 1].segment ? lengths[j - 1] + segment.length : 0;
    if (lengths[j] > best) {
      best = lengths[j];
      oldEnd = index + segment.length;
      newEnd = next[j - 1].index + segment.length;
    }
  }
  if (best < 4) return pair;
  const shared = removed.slice(oldEnd - best, oldEnd);
  if (!/[\p{L}\p{N}…]/u.test(shared)) return pair;
  return [...editSpans(removed.slice(0, oldEnd - best), added.slice(0, newEnd - best), depth + 1),
    { shared }, ...editSpans(removed.slice(oldEnd), added.slice(newEnd), depth + 1)];
}

const kindWord = (kind) => (kind ? kindLabel(kind) : t("Entry"));

/** Everything a sentence about a change can name; `named(id, title)` gives an entry as markup. */
export function wordsOf({ op, item, kind, title, detail, fields = [] }, named) {
  const { from, to, toTitle, relation = "relates", parent, status, title: renamed, name } = detail ?? {}, link = op.endsWith("linked");
  return {
    kind: kindWord(kind), entry: named(item, title), fields: fields.map(fieldName).join(", "), name: name ?? to ?? "?", from: link ? named(from ?? item, title) : renamed?.from ?? "", to: link && named(to, toTitle),
    relation: relationLabel(relation), place: parent && named(parent.to), status: status && stateLabel(status.to),
  };
}
const SENTENCE = {
  created: msg("{kind} {entry} created"), deleted: msg("{kind} {entry} deleted"), restored: msg("{kind} {entry} restored"), linked: msg("Link: {from} {relation} {to}"), unlinked: msg("Link removed: {from} {relation} {to}"),
  vision: msg("Project vision revised"), "project-created": msg("Project “{name}” created"), "project-renamed": msg("Project renamed to “{name}”"), "project-trashed": msg("Project moved to trash"), "project-restored": msg("Project restored from trash"),
};
function sentenceFor({ op, detail, fields = [] }) {
  const { parent, status, title } = detail ?? {}, only = fields.length === 1 && fields[0];
  if (op === "moved") return !parent ? msg("{entry} moved") : parent.to === null ? msg("{entry} moved to project level") : msg("{entry} moved to {place}");
  if (SENTENCE[op]) return SENTENCE[op];
  if (only === "status" && status?.to) return msg("{entry} is now {status}");
  if (only === "title" && title) return msg("“{from}” renamed to {entry}");
  if (only === "body") return msg("{kind} {entry} revised");
  return only || fields.length ? msg("{kind} {entry} edited: {fields}") : msg("{kind} {entry} edited");
}
/** A change as one short sentence. */
export const describe = (change, named) => rich(sentenceFor(change), wordsOf(change, named));

/** What an edit replaced, as short lines. */
export function fieldLines({ op, detail }, targets = {}) {
  const line = (name, text, as = (value) => value ?? "") => detail?.[name] && t(text, { from: as(detail[name].from), to: as(detail[name].to) }), { body, parent } = detail ?? {};
  return [
    line("title", msg("Title: “{from}” → “{to}”")), line("status", msg("Status: {from} → {to}"), (value) => stateLabel(value) ?? tc("status", "none")), line("kind", msg("Kind: {from} → {to}"), kindWord),
    line("parent", op === "moved" ? msg("Previously: {from}") : msg("Location: {from} → {to}"), (id) => (id === null ? t("Project level") : targets[id]?.title ? t("“{title}”", targets[id]) : t("a topic that no longer exists"))),
    body && t("Text: {from} → {to} characters", { from: formatNumber(body.fromLength), to: formatNumber(body.toLength) }), line("url", msg("Address changed")), line("fileName", msg("File: “{from}” → “{to}”")), !parent && line("position", msg("Order changed")),
  ].filter(Boolean);
}

const COUNTED = { created: [msg("{n} created")], updated: [msg("{n} edited")], moved: [msg("{n} moved")], deleted: [msg("{n} deleted")], restored: [msg("{n} restored")], linked: [msg("{n} new link"), msg("{n} new links")], unlinked: [msg("{n} link removed"), msg("{n} links removed")] };
/** "5 changes: 3 created, 2 edited". A very large version lists only its first changes. */
export function tally({ changes, total, totals }) {
  const by = Map.groupBy(changes, ({ op }) => op), count = op => totals?.[op] ?? by.get(op)?.length;
  const counts = Object.entries(COUNTED).filter(([op]) => count(op)).map(([op, [one, many = one]]) => tn(count(op), one, many));
  return `${tn(total, "{n} change", "{n} changes")}${counts.length ? `: ${counts.join(", ")}` : ""}${!totals && total > changes.length ? ` ${t("(selection)")}` : ""}`;
}
