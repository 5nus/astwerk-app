// A proposal for the outline of a project. An AI application names what makes
// it hard to find something, and for each point the steps that would put it
// right. That changes nothing. The person sees the outline there is beside the
// one there would be and takes over the points they agree with. What somebody
// has moved, renamed or deleted in the meantime stays as it is.
import { mentions } from "../shared/references.mjs";
import { applyChanges } from "./changes.mjs";
import { UserError, missing } from "./errors.mjs";
import { links as linksOf } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { checkRevision, reviewState } from "./reviews.mjs";
import { safe, sha, stateOf } from "./timeline.mjs";
import { liveTodos, todosOf } from "./todos.mjs";
import { quoted } from "./values.mjs";
import { saveState } from "./work.mjs";

/** More steps than an application can send as one change would never be looked through. */
const MOST = 100;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`, stepsOf = (findings) => findings.flatMap(({ operations }) => operations);

// ── Handing one in ──────────────────────────────────────────

export function suggestOutline(c, { project, expected_revision: expected, assessment, findings: given }) {
  const findings = given.map(({ text, operations }) => ({ text: text.trim(), operations: operations.map((step) => (step.op === "create" ? { ...step, fields: { ...step.fields, kind: "topic" } } : step)) }));
  const { db } = c, id = c.project(project, true), state = reviewState(db, id), steps = stepsOf(findings), { live, snapshot, dependents } = held(db, id), places = {}, edits = {}, seen = {};
  checkRevision(db, id, expected);
  if (steps.length > MOST) throw new UserError(`Höchstens ${MOST} Schritte in allen Befunden zusammen, es sind ${steps.length}. Verschiebe mehrere Einträge mit einem move.`);
  const topic = (own) => {
    const entry = live.get(own);
    if (!entry) throw missing(`Eintrag #${own} nicht gefunden`);
    if (entry.kind !== "topic") throw new UserError(`${quoted(entry.title)} (#${own}) ist kein Thema. Ein Vorschlag zur Gliederung ändert, verbindet und löscht nur Themen. Einträge verschiebt er, und aus einer Notiz kann er mit fields.kind="task" eine Aufgabe machen.`);
    return entry;
  };
  /** The words of a topic, or a note that speaks of something to do and becomes that task. Its text stays. */
  const edited = ({ id: own, fields: { kind, body: worded } }) => {
    if (kind === undefined) return topic(own);
    const entry = live.get(own);
    if (!entry) throw missing(`Eintrag #${own} nicht gefunden`);
    if (entry.kind !== "note" || worded !== undefined) throw new UserError(`${quoted(entry.title)} (#${own}): Ein Vorschlag kann nur aus einer Notiz eine Aufgabe machen. Dabei darf er den Titel ändern, der Text bleibt.`);
    return entry;
  };
  const once = (known, own, value) => { if (Object.hasOwn(known, own)) throw new UserError(`#${own} kommt in zwei Schritten vor. Die Person wählt einzelne Befunde aus. Verschiebe deshalb jeden Eintrag nur einmal, und ändere jedes Thema nur einmal.`); known[own] = value; };
  for (const { op, ...step } of steps) {
    if (op === "move") for (const { id: own } of step.entries) once(places, own, live.get(own)?.parent ?? null);
    else if (op === "edit") { edited(step); once(edits, step.id, true); }
    else if (op === "merge") { topic(step.id); topic(step.into); }
    else if (op === "trash") topic(step.id);
    else if (op === "relate") { topic(step.from); topic(step.to); }
    const involved = [step.id, step.into, step.from, step.to, step.parent, ...(step.entries ?? []).flatMap(({ id, parent }) => [id, parent]), ...(step.ids ?? []), ...(op === "merge" ? dependents(step.id) : [])];
    for (const own of involved) if (live.has(own)) seen[own] ??= snapshot(own);
  }
  // All of it at once, as if the person had agreed to everything. That checks each step and shows what becomes of the outline.
  applyChanges(db, id, { operations: steps, preview: true }, { actor: c.actor, careful: "always", changes: c.changes });
  state.outline = { at: Date.now(), actor: safe(c.actor) ?? "MCP", revision: expected, assessment: assessment.trim(), findings, places, seen, refs: {} };
  c.audit.review = { action: "suggest_outline", findings: findings.length };
  saveState(db, id, state);
  db.touch(id, c.actor, `Vorschlag zur Gliederung · ${count(findings.length, "Befund", "Befunde")}`);
  return { findings: findings.length, revision: projectOf(db, id).rev };
}

// ── What of it is still to be done ──────────────────────────

const key = ({ from, to, relation }) => `${relation} ${relation === "relates" ? [from, to].sort((a, b) => a - b).join(" ") : `${from} ${to}`}`;
/** The project as a plan has to know it. */
function held(db, id) {
  const { folders, assignments } = todosOf(db, id), links = linksOf(db, id), edges = new Map(), stamps = new Map();
  const live = new Map(db.all("SELECT id, parent_id AS parent, kind, title, item_revision, CASE kind WHEN 'topic' THEN body ELSE '' END AS body FROM items WHERE project_id = ? AND deleted IS NULL", id).map((entry) => [entry.id, entry]));
  for (const link of links) for (const end of [link.from, link.to]) {
    if (!edges.has(end)) edges.set(end, []);
    edges.get(end).push(key(link));
  }
  for (const [own, keys] of edges) edges.set(own, sha(JSON.stringify(keys.sort())));
  // Merging a topic can move any direct child and rewrite mentions
  // anywhere in the project. Build that index only for plans with merges.
  let affected;
  function dependents(own) {
    if (!affected) {
      affected = new Map();
      const add = (topic, child) => {
        if (!affected.has(topic)) affected.set(topic, new Set());
        affected.get(topic).add(child);
      };
      for (const { id, parent } of live.values()) if (parent) add(parent, id);
      for (const entry of db.all("SELECT id, body FROM items WHERE project_id = ? AND deleted IS NULL AND instr(body, '[[#')", id)) {
        for (const topic of mentions(entry.body)) if (entry.id !== topic) add(topic, entry.id);
      }
    }
    return affected.get(own) ?? [];
  }
  // An undo restores the contents, including the previous place, but not
  // item_revision. Only read full texts when a step needs a new fingerprint.
  function snapshot(own) {
    if (!stamps.has(own)) {
      const row = db.get("SELECT * FROM items WHERE project_id = ? AND id = ? AND deleted IS NULL", id, own);
      stamps.set(own, { kind: row.kind, revision: row.item_revision, stamp: sha(JSON.stringify([stateOf(row), row.review])), links: connections(own), ...(row.kind === "topic" && { body: sha(row.body) }) });
    }
    return stamps.get(own);
  }
  const connections = own => edges.get(own) ?? null;
  const matches = (own, basis) => !!basis?.stamp && connections(own) === basis.links &&
    (live.get(own).item_revision === basis.revision || snapshot(own).stamp === basis.stamp);
  const same = (own, basis) => matches(own, basis) || matches(own, basis?.applied) || matches(own, basis?.previous);
  return { live, snapshot, dependents, same, folders: new Set(folders.map(folder => folder.id)), assignments, linked: new Set(links.map(key)) };
}
const inFolder = (folder) => `folder ${folder}`;
/** What a step stands on that another step creates. */
const usedBy = ({ op, parent, entries = [], container, folder }) => (op === "create_folder" ? [container && inFolder(container)] : op === "add_to_folder" ? [inFolder(folder)] : [parent, ...entries.map((entry) => entry.parent)]).filter((name) => typeof name === "string");
const createdBy = ({ op, ref, folder }) => (op === "create" ? ref : op === "create_folder" ? inFolder(folder) : null);

/**
 * The steps of the chosen findings that are left, ready to be applied, and how
 * many of them are their own: a topic they need comes along even if another
 * finding creates it. `changed` are entries that are no longer as the
 * application saw them, `kept` topics that stay because something still stands there.
 */
function planOf({ live, folders, assignments, linked, same, dependents }, { findings, places, seen, refs }, chosen) {
  const all = findings.flatMap(({ operations }, at) => operations.map((step) => ({ step, own: chosen.includes(at) }))), needed = new Set();
  // From behind: whatever is used was created before.
  for (const each of all.toReversed()) { each.wanted = each.own || needed.has(createdBy(each.step)); if (each.wanted) for (const name of usedBy(each.step)) needed.add(name); }

  const operations = [], made = new Set(), gone = new Set(), tasks = new Set(), changed = new Set(), kept = new Set(), parents = new Map(Array.from(live, ([own, { parent }]) => [own, parent]));
  const here = (own) => live.has(own) && !gone.has(own), empty = (own) => ![...parents].some(([below, parent]) => parent === own && !gone.has(below));
  // A destination can still receive entries after a rename. Changing the
  // entry itself needs a complete basis, also for proposals from older apps.
  const sameKind = own => live.get(own).kind === seen[own]?.kind;
  const unchanged = own => { if (same(own, seen[own])) return true; changed.add(own); return false; };
  /** Where something goes to, or undefined if that place is not there any more. */
  const at = (place) => (place === null || place === undefined ? null : typeof place === "string" ? (live.has(refs[place]) ? refs[place] : made.has(place) ? place : undefined) : here(place) && sameKind(place) ? place : undefined);
  /** A folder this proposal creates may carry the name of one that somebody else has made since. */
  const meant = new Set(all.flatMap(({ step: { op, folder } }) => (op === "create_folder" ? [folder] : [])));
  const hasFolder = (folder) => made.has(inFolder(folder)) || (folders.has(folder) && (!meant.has(folder) || Object.hasOwn(refs, inFolder(folder))));
  /** Where what stood at a topic is found now, if that topic has been merged into another since. */
  const became = new Map(all.flatMap(({ step: { op, id: own, into } }) => (op === "merge" ? [[own, into]] : [])));
  const since = (place) => { while (!live.has(place) && became.has(place)) place = became.get(place); return place; };
  let mine = 0;
  const add = (step, own) => { operations.push(step); mine += Number(own); };
  const STEPS = {
    create(step, own) {
      const parent = at(step.parent);
      if (live.has(refs[step.ref])) return;
      if (parent === undefined) { changed.add(step.parent); return; }
      made.add(step.ref); parents.set(step.ref, parent); add({ ...step, parent }, own);
    },
    create_folder(step, own) {
      if (folders.has(step.folder) || made.has(inFolder(step.folder)) || (step.container && !hasFolder(step.container))) return;
      made.add(inFolder(step.folder)); add(step, own);
    },
    move({ entries }) {
      const left = entries.filter(({ id: own, parent }) => {
        const target = at(parent), now = live.get(own)?.parent;
        if (!here(own) || now === target) return false;
        if (target === undefined || now !== since(places[own])) { changed.add(own); return false; }
        if (!unchanged(own)) return false;
        parents.set(own, target);
        return true;
      });
      if (left.length) add({ op: "move", entries: left.map(({ id: own, parent }) => ({ id: own, parent: at(parent) })) }, true);
    },
    edit({ id: own, fields }) {
      if (!here(own)) return;
      const now = live.get(own), left = Object.fromEntries(Object.entries(fields).filter(([name, value]) => now[name] !== value)), names = Object.keys(left);
      if (!names.length) return;
      if (!unchanged(own)) return;
      // An earlier finding, accepted after a merge, must not replace the
      // combined text with a draft based on just one of the two topics.
      if ("body" in left && sha(now.body) !== seen[own].body) { changed.add(own); return; }
      if (left.kind) tasks.add(own);
      add({ op: "edit", id: own, fields: left }, true);
    },
    merge({ id: own, into }) {
      if (!here(own)) return;
      if (!here(into)) { changed.add(own); return; }
      const affected = new Set([own, into, ...dependents(own)]);
      let blocked = false;
      for (const id of affected) if (here(id) && !unchanged(id)) blocked = true;
      if (blocked) return;
      for (const [below, parent] of parents) if (parent === own) parents.set(below, into);
      gone.add(own); add({ op: "merge", id: own, into }, true);
    },
    trash({ id: own }) {
      if (!here(own)) return;
      if (!unchanged(own)) return;
      if (empty(own)) { gone.add(own); add({ op: "trash", id: own }, true); } else kept.add(own);
    },
    relate(step) {
      const ends = [step.from, step.to];
      if (!linked.has(key(step)) && ends.every(end => here(end) && sameKind(end)) && ends.every(unchanged)) add(step, true);
    },
    add_to_folder({ folder, ids }) {
      const left = ids.filter((own) => here(own) && (live.get(own).kind === "task" || tasks.has(own)) && !assignments[own]?.includes(folder) && unchanged(own));
      if (!hasFolder(folder)) for (const own of left) changed.add(own);
      else if (left.length) add({ op: "add_to_folder", folder, ids: left }, true);
    },
  };
  for (const { step, own, wanted } of all) if (wanted) STEPS[step.op](step, own);
  return { operations, mine, changed: [...changed].filter((own) => typeof own === "number"), kept: [...kept] };
}
function proposalOf(db, id) {
  const { outline } = reviewState(db, id);
  if (!outline) throw new UserError("Es gibt keinen Vorschlag zur Gliederung.", 409);
  return outline;
}

// ── What the person sees and decides ────────────────────────

/** What steps do to the outline, in the words of the person: so many topics are new, go away or are called or described differently, so many entries move, and so many notes become tasks. */
function effectOf(operations) {
  const effect = { fresh: 0, moved: 0, merged: 0, gone: 0, reworded: 0, tasks: 0, other: 0 }, KIND = { create: "fresh", merge: "merged", trash: "gone", edit: "reworded" };
  for (const { op, entries, fields } of operations) if (op === "move") effect.moved += entries.length; else effect[op === "edit" && fields.kind ? "tasks" : KIND[op] ?? "other"]++;
  return effect;
}
/** For the board: each finding with how much of it is left to do. */
export function outlineProposal(db, id) {
  const { outline } = reviewState(db, id);
  if (!outline) return null;
  const project = held(db, id), { at, actor, revision, assessment, findings } = outline;
  return { at, actor, revision, assessment, findings: findings.map(({ text }, index) => { const { operations, mine, changed, kept } = planOf(project, outline, [index]); return { text, left: mine, effect: effectOf(operations), changed: changed.length, kept: kept.length }; }) };
}
/** For another application, so that it can build on it or carry it out instead of handing in the same again. */
export function proposalText(db, id) {
  const found = outlineProposal(db, id), state = ({ left, kept, changed }) => (left || kept ? "noch offen" : changed ? "von der Person inzwischen anders gelöst" : "übernommen");
  return found ? [[`## Vorschlag zur Gliederung, über den die Person im Kontrollzentrum entscheidet (von ${found.actor})`, found.assessment, ...found.findings.map((finding) => `- ${finding.text} (${state(finding)})`), "Ein neuer Vorschlag ersetzt diesen."].join("\n")] : [];
}
const chosenOf = ({ findings }, chosen) => { if (!chosen.length || chosen.some((at) => at >= findings.length)) throw new UserError("Ungültige Auswahl", 409); return chosen; };

/** Bind a confirmation to the proposal, selection and exact plan seen on
 * this generation of the board. This supplements the project revision check. */
function selection(db, project, proposal, findings) {
  const { id, rev } = project, heldNow = held(db, id), plan = planOf(heldNow, proposal, chosenOf(proposal, findings));
  const shown = { generation: db.generation(), project: id, revision: rev, at: proposal.at, proposal_revision: proposal.revision, findings };
  return { ...plan, heldNow, shown: { ...shown, preview_key: sha(JSON.stringify([shown, plan.operations])) } };
}

/** The trial supplies the final state, also of an entry updated several
 * times. Only changed and new texts are sent. The board already has the rest. */
export function previewOutline(db, project, chosen) {
  return db.write(() => {
    const current = projectOf(db, project), { id } = current, proposal = proposalOf(db, id), changes = { created: [], updated: [] };
    const { operations, changed, kept, shown } = selection(db, current, proposal, chosen);
    let todos;
    const trial = applyChanges(db, id, { operations, preview: true }, { actor: "Du", review: false, careful: "always", changes,
      onPreview() { todos = liveTodos(db, id); } });
    const { nodes, links } = changes.outline, texts = new Map(changes.created.map(entry => [entry.id, entry.body]));
    const details = ({ url, file, fileName, mime, metadata, bibliography }) => ({ url, file, fileName, mime, metadata, bibliography });
    const extra = new Map(changes.created.map(entry => [entry.id, details(entry)]));
    for (const { before, after } of changes.updated) {
      if (before.body !== after.body) texts.set(after.id, after.body);
      if (JSON.stringify(details(before)) !== JSON.stringify(details(after))) extra.set(after.id, details(after));
    }
    const items = Array.from(nodes.values(), ({ entry }) => ({ ...entry, body: texts.get(entry.id) ?? "", ...extra.get(entry.id) }));
    const merges = trial.operations.filter(step => step.op === "merge").map(({ merged, id, retained }) => ({ from: merged, to: id, retained }));
    return { ...shown, items, links, todos, merges, written: [...texts.keys()].filter(own => nodes.has(own)), created: changes.created.map(entry => entry.id), changed, kept, steps: operations.length };
  });
}
export function acceptOutline(c, { project, findings: chosen, expected_revision: expected, preview_key: key }) {
  const { db } = c, id = c.project(project, true), state = reviewState(db, id), proposal = proposalOf(db, id);
  checkRevision(db, id, expected);
  const { operations, changed, kept, shown, heldNow } = selection(db, projectOf(db, id), proposal, chosen);
  if (key !== shown.preview_key) throw new UserError("Die Vorschau passt nicht mehr zur Auswahl. Bitte erneut prüfen.", 409);
  if (!operations.length) throw new UserError("Davon ist nichts mehr zu tun.", 409);
  // A partial acceptance can move a child on merge, redirect a mention or
  // convert a note. Carry forward only entries that still matched beforehand.
  const eligible = Object.keys(proposal.seen).map(Number).filter(own => heldNow.live.has(own) && heldNow.same(own, proposal.seen[own]));
  const { refs, revision, undo_token } = applyChanges(db, id, { operations }, { actor: c.actor, review: false, careful: "always", changes: c.changes });
  const result = held(db, id);
  for (const entry of c.changes.created) if (result.live.has(entry.id)) proposal.seen[entry.id] = result.snapshot(entry.id);
  for (const own of eligible) {
    const basis = proposal.seen[own];
    if (!result.live.has(own) || result.same(own, basis)) continue;
    basis.previous = basis.applied;
    basis.applied = result.snapshot(own);
  }
  // Findings left for later may build on a topic or folder that is there now.
  state.outline = { ...proposal, refs: { ...proposal.refs, ...refs, ...Object.fromEntries(operations.flatMap(({ op, folder }) => (op === "create_folder" ? [[inFolder(folder), folder]] : []))) } };
  saveState(db, id, state);
  return { revision, undo_token, changed, kept };
}
export function discardOutline(c, { project, expected_revision: expected }) {
  const { db } = c, id = c.project(project, true), { outline, ...state } = reviewState(db, id);
  checkRevision(db, id, expected);
  if (!outline) return { revision: expected };
  saveState(db, id, state);
  db.touch(id, c.actor, "Vorschlag zur Gliederung verworfen");
  return { revision: projectOf(db, id).rev };
}
