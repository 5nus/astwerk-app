// Checking the outline of a project. What stands out by counting is shown at
// once, no AI is needed for that. What an AI has proposed is taken apart into
// its findings: the outline there is and the one there would be stand side by
// side, and the person takes over what they agree with.
import { $, $$, ACTIONS, S, api, guard, html, msg, relationLabel, reload, rich, t, tn, toast, undoing } from "../core.js";
import { isTopic, outlineOf, remarksOn, pathOf } from "../../shared/structure.mjs";
import { people, typeName } from "../files/bibliography.js";
import { line, when } from "./companion.js";
import { ask, button, count, fold, joined, repaint, slot, typed } from "./state.js";

const NAMED = 6, FIRST = 5;
const name = ({ entry: { id, title } }) => button("open", title, { id }, "link");
const names = (nodes) => html`${nodes.slice(0, NAMED).map((node, at) => html`${at > 0 && ", "}${name(node)}`)}${nodes.length > NAMED && ` ${t("and {count} more", { count: nodes.length - NAMED })}`}`;
/** What stands out, in one sentence each. src/server/structure.mjs says the same to an AI application, with what it might do about it. */
const REMARKS = {
  chain: msg("Each of these topics holds nothing but the next one: {names}"), wide: msg("{n} entries stand side by side in {names}. Nobody takes in that many."), top: msg("{n} entries stand side by side on the top level. Nobody takes in that many."),
  loose: msg("{n} entries in {names} stand beside its subtopics, not in one of them."), outside: msg("These belong to no topic: {names}"),
  flat: msg("{n} main topics stand side by side, {of} of them without subtopics. Do some of them belong together?"), small: msg("{n} main topics stand side by side, and these are much smaller than the others: {names}"),
  alike: msg("These two topics have nearly the same name: {names}"), "by-kind": msg("Named after a kind or an urgency, not after a subject: {names}"), "no-text": msg("Nothing says yet what belongs here: {names}"),
  asks: msg("These notes ask something. What is still open is a task: {names}"), single: msg("Only one or two entries are in here: {names}"), empty: msg("Nothing is in here yet: {names}"), apart: msg("{n} of {of} entries in {names} are linked with other main topics."), uneven: msg("{names} holds {n} of {of} entries, more than half of the project."),
};
function said({ rule, nodes, n, of }) {
  const about = nodes.filter(Boolean), text = REMARKS[rule === "wide" && !about.length ? "top" : rule];
  return rich(text, { names: names(about), n, of });
}

/** The open project as an outline, put together once for each state of it. */
let last = {};
function present() {
  const { items, links } = S.data;
  if (last.items !== items) { const view = outlineOf(items, links); last = { items, view, remarks: remarksOn(view) }; }
  return last;
}
function counted(remarks) {
  const list = (some) => html`<ul class="ol-remarks">${some.map((remark) => html`<li>${said(remark)}</li>`)}</ul>`;
  if (!remarks.length) return html`<p>${t("Nothing stands out by counting. Whether topics overlap and everything stands in its place, only the content can tell.")}</p>`;
  const first = remarks.length > FIRST + 1 ? FIRST : remarks.length;
  return html`${list(remarks.slice(0, first))}${remarks.length > first && fold("remarks", t("{n} more", { n: remarks.length - first }), list(remarks.slice(first)))}
    <p class="pr-note">${t("These are hints, not faults. An uneven mind map can be exactly right.")}</p>`;
}

// ── Side by side ────────────────────────────────────────────

/** For each project the topics that show their entries, on both sides alike, and the entry looked for on the other side. */
const opened = new Map(), shownIn = () => { const id = [S.data.generation, S.data.project.id].join(":"); if (!opened.has(id)) opened.set(id, { topics: new Set(), found: null }); return opened.get(id); };
/** What is different about a topic or an entry on the other side. */
function change(node, other, { fresh, proposed, merged }) {
  const { id, title } = node.entry, there = other.nodes.get(id), place = there?.home;
  if (!there && merged?.has(id)) return t("merges into “{title}”", { title: merged.get(id) });
  if (!there) return proposed ? fresh.has(id) && t("new") : t("goes away");
  const moved = place?.entry.id !== node.home?.entry.id && (proposed ? (place ? t("was in “{title}”", place.entry) : t("was on the top level")) : place ? t("goes to “{title}”", place.entry) : t("goes to the top level"));
  const turned = there.entry.kind !== node.entry.kind && (proposed ? t("was a note") : t("becomes a task"));
  return joined(there.entry.title !== title && (proposed ? t("was “{title}”", there.entry) : t("becomes “{title}”", there.entry)), turned, moved);
}
/** The full change, including the end of long texts and rewritten mentions. */
function wording({ entry: { id, body } }, other) {
  const there = other.nodes.get(id)?.entry;
  if (there?.body === body) return null;
  return body ? html`<p class="ol-text">${body}</p>` : there && html`<p class="ol-text"><em>${t("Empty")}</em></p>`;
}
/** A merge may carry over a file, an address or source details without
 * changing a single word of the topic's text. */
function details({ entry }, other) {
  const there = other.nodes.get(entry.id)?.entry, rows = [];
  if (entry.url && entry.url !== there?.url) rows.push(["URL", entry.url]);
  if (entry.file && entry.file !== there?.file) rows.push([t("File"), joined(entry.fileName || entry.file, entry.mime)]);
  for (const { name, value } of entry.metadata ?? []) {
    if (!there?.metadata?.some(field => field.name === name && field.value === value)) rows.push([name, value]);
  }
  for (const [field, value] of Object.entries(entry.bibliography ?? {})) {
    if (JSON.stringify(value) === JSON.stringify(there?.bibliography?.[field])) continue;
    if (field === "author") rows.push([t("Authors"), people(value).join(", ")]);
    else if (field === "issued") {
      const range = value["date-parts"]?.map(parts => parts.join("-")).join(" – ");
      rows.push([t("Published"), joined([range, value.raw, value.literal, value.season, value.circa].filter(v => v !== undefined).map(String))]);
    }
    else if (field === "type") rows.push([t("Publication type"), typeName(value)]);
    else if (field === "publisher") rows.push([t("Publisher"), value]);
    else rows.push([field, typeof value === "object" ? JSON.stringify(value) : String(value)]);
  }
  return rows.length > 0 && html`<dl class="ol-details">${rows.map(([name, value]) => html`<dt>${name}</dt><dd>${value}</dd>`)}</dl>`;
}
function side(label, view, other, how) {
  const { topics: open, found } = shownIn(), key = how.proposed ? "new" : "old";
  const mark = (node) => { const what = change(node, other, how); return what && html` <small class="ol-mark">${what}</small>`; };
  // Only ordinary leaves may be folded away. A note or task can itself
  // contain a topic, and a redirected reference can change any entry.
  const foldable = ({ entry, children }) => {
    const there = other.nodes.get(entry.id)?.entry;
    return entry.kind !== "topic" && !children.length && !how.written.has(entry.id) && there?.kind === entry.kind && there.title === entry.title;
  };
  const children = new Map(), order = view.top.slice(), rows = new Map();
  for (const node of order) {
    const visible = node.children.filter(child => !isTopic(node) || open.has(node.entry.id) || !foldable(child));
    children.set(node, visible);
    for (const child of visible) order.push(child);
  }
  const list = nodes => nodes.length > 0 && html`<ul>${nodes.map(node => rows.get(node))}</ul>`;
  for (const node of order.reverse()) {
    const { id, title } = node.entry;
    let heading;
    if (isTopic(node)) {
      const text = html`${title}${count(node.entries)}${mark(node)}`;
      heading = node.children.some(foldable) ? button("ol-open", text, { id }, "ol-topic", html`aria-expanded="${open.has(id)}"`) : html`<span class="ol-topic">${text}</span>`;
    } else {
      heading = html`${button("ol-find", html`${title}${mark(node)}`, { id }, id === found ? "ol-entry on" : "ol-entry", id === found && html`aria-current="true"`)}${id === found && !how.proposed && button("open", t("Open entry"), { id }, "link")}`;
    }
    rows.set(node, html`<li data-key="${id}">${heading}${wording(node, other)}${details(node, other)}${list(children.get(node))}</li>`);
  }
  const loose = view.top.filter(node => !isTopic(node));
  return html`<section class="ol-side" data-key="${key}" data-side="${key}" aria-label="${label}"><h3>${label}</h3>${list(view.top.filter(isTopic))}${loose.length > 0 && html`<h4>${t("Without a topic")}</h4>${list(loose)}`}</section>`;
}

function trial(value) {
  const { view } = present(), written = new Set(value?.written);
  const items = value?.items.map(entry => {
    const old = view.nodes.get(entry.id)?.entry;
    return { ...old, ...entry, body: written.has(entry.id) ? entry.body : old?.body ?? "" };
  });
  return { view, written, next: items ? outlineOf(items, value.links) : view };
}

/** The two trees cannot show which topics merged, links or task folders.
 * Compare the actual trial against the open project, including side effects. */
function effects({ merges, todos }, view, next) {
  const lines = [], labels = new Map(), repeated = new Set();
  for (const tree of [view, next]) for (const { entry: { title, id } } of tree.nodes.values()) {
    if (labels.has(title) && labels.get(title) !== id) repeated.add(title);
    labels.set(title, id);
  }
  const title = (id, tree) => {
    const node = tree.nodes.get(id) ?? view.nodes.get(id);
    if (!node?.entry.title) return `#${id}`;
    if (!repeated.has(node.entry.title)) return node.entry.title;
    const path = [...pathOf(node), node].map(each => each.entry.title).join(" › ");
    return `${path} (#${id})`;
  };
  for (const { from, to, retained } of merges) {
    lines.push(t("Merge “{source}” into “{target}”.", { source: title(from, view), target: title(to, next) }));
    if (retained) lines.push(t("Keep a copy of “{source}” under “{target}” for the details that do not fit.", { source: title(from, view), target: title(to, next) }));
  }
  const old = S.data.todos, before = new Set(old.folders.map(folder => folder.id)), folders = new Map(todos.folders.map(folder => [folder.id, folder]));
  const path = id => {
    const parts = [];
    for (let folder = folders.get(id); folder; folder = folders.get(folder.parent)) parts.push(folder.name);
    return parts.reverse().join(" › ");
  };
  for (const { id } of todos.folders) if (!before.has(id)) lines.push(t("Create folder “{folder}”.", { folder: path(id) }));
  for (const [id, placed] of Object.entries(todos.assignments)) for (const folder of placed) {
    if (!old.assignments[id]?.includes(folder)) lines.push(t("Add “{task}” to “{folder}”.", { task: title(Number(id), next), folder: path(folder) }));
  }
  const key = ({ from, to, relation }) => JSON.stringify([relation, ...(relation === "relates" && from > to ? [to, from] : [from, to])]);
  for (const [tree, other] of [[view, next], [next, view]]) {
    const there = new Set(other.links.map(key));
    for (const link of tree.links) if (!there.has(key(link))) {
      const edge = { from: title(link.from, tree), relation: relationLabel(link.relation), to: title(link.to, tree) };
      lines.push(tree === next ? t("New link · “{from}” {relation} “{to}”", edge) : t("Removed link · “{from}” {relation} “{to}”", edge));
    }
  }
  return lines.length > 0 && html`<ul class="ol-effects ol-remarks">${lines.map(line => html`<li>${line}</li>`)}</ul>`;
}

// ── The proposal ────────────────────────────────────────────

const send = body => api("POST", `/api/projects/${S.data.project.id}/outline-proposal`, body, undefined, S.data.generation);
const findingId = ({ at, revision }, index) => `${at}-${revision}-${index}`;
/** The findings there is still something to do about, and those of them that are ticked. */
function chosenOf(proposal) {
  const open = proposal.findings.flatMap(({ left, kept }, index) => (left || kept ? [index] : []));
  return { open, chosen: open.filter(index => typed(`ol-finding:${findingId(proposal, index)}`, true)) };
}
const keyOf = ({ generation, project, revision, at, proposal_revision, findings }) => JSON.stringify([generation, project, revision, at, proposal_revision, findings]);
function preview(proposal, chosen, load = false) {
  if (!chosen.length) return {};
  const { generation, project } = S.data;
  const key = keyOf({ generation, project: project.id, revision: project.rev, at: proposal.at, proposal_revision: proposal.revision, findings: chosen });
  const request = async () => {
    const value = await send({ action: "preview", findings: chosen });
    if (!value || keyOf(value) !== key || !/^[a-f0-9]{64}$/.test(value.preview_key)) throw new Error(t("The preview is out of date. Reload it to check your selection."));
    return value;
  };
  return slot("outline", key, load ? request : undefined, { fresh: true });
}
/** What it would do, as far as something is left to do. */
const effectOf = ({ fresh, moved, merged, gone, reworded, tasks, other }) => joined(fresh > 0 && tn(fresh, "one new topic", "{n} new topics"), moved > 0 && tn(moved, "one entry moves", "{n} entries move"), merged > 0 && tn(merged, "one topic merges into another", "{n} topics merge into others"), gone > 0 && tn(gone, "one topic goes away", "{n} topics go away"),
  reworded > 0 && tn(reworded, "one topic is worded differently", "{n} topics are worded differently"), tasks > 0 && tn(tasks, "one note becomes a task", "{n} notes become tasks"), other > 0 && tn(other, "one change to folders or links", "{n} changes to folders or links"));
function finding({ text, left, effect, changed, kept }, index, proposal, ticked) {
  const facts = joined(left ? effectOf(effect) : !kept && !changed && t("Taken over"), !left && kept > 0 && t("Possible once nothing is left in the topic"), changed > 0 && tn(changed, "One entry has been changed since and stays as it is", "{n} entries have been changed since and stay as they are"));
  return html`<li data-key="${index}">${left || kept ? html`<label><input type="checkbox" name="ol-finding" value="${findingId(proposal, index)}" ${ticked && "checked"}> <span>${text}</span></label>` : html`<p>${text}</p>`}<small>${facts}</small></li>`;
}
function proposed(proposal) {
  const { at, actor, revision, assessment, findings } = proposal, { open, chosen } = chosenOf(proposal);
  const { value, error } = preview(proposal, chosen, true), ready = !!value && value.steps > 0;
  const { view, next, written } = trial(value), fresh = new Set(value?.created);
  const merged = new Map(value?.merges.map(({ from, to }) => [from, (next.nodes.get(to) ?? view.nodes.get(to))?.entry.title || `#${to}`]));
  return html`<small>${joined(t("Proposal"), actor, when(at), `R${revision}`)}</small><p>${assessment}</p>
    <ol class="ol-findings">${findings.map((each, index) => finding(each, index, proposal, chosen.includes(index)))}</ol>
    ${error ? html`<p class="error-box" role="alert">${error.message} ${button("ol-retry", t("Try again"), {}, "link")}</p>` :
      chosen.length > 0 && !value && html`<p role="status">${t("Loading…")}</p>`}
    ${value && effects(value, view, next)}
    ${line(open.length > 0 && button("ol-accept", t("Take over the chosen changes"), { preview: value?.preview_key }, "btn small accent", !ready && "disabled"), button("ol-discard", open.length ? t("Discard proposal") : t("Close proposal")))}
    ${open.length > 0 && (!chosen.length || value) && html`<div class="ol-sides">${side(t("Today"), view, next, { written, merged })}${side(t("With the chosen changes"), next, view, { fresh, written, proposed: true })}</div>
      <p class="pr-note">${t("Click a topic to see its entries, and an entry to see where it stands on the other side.")}</p>`}`;
}

export function outlinePart({ outline } = {}) {
  const { remarks } = present();
  return html`<section class="ol" aria-labelledby="ol-title"><h2 id="ol-title">${t("Check the outline")}</h2>
    ${outline ? proposed(outline) : html`<p>${t("Do people find what they are looking for? Astwerk shows what stands out by counting. A connected AI also reads the content and can propose a better outline. You see both side by side and decide.")}</p>`}
    ${outline ? fold("counted", t("What stands out by counting"), counted(remarks)) : counted(remarks)}
    ${S.data.project.aiAccess === "write" ? line(button("ol-copy", outline ? t("Copy the request for a new proposal") : t("Copy the request for an AI"))) : html`<p class="pr-note">${t("A proposal from an AI needs AI write access. It changes nothing until you take it over.")}</p>`}</section>`;
}

Object.assign(ACTIONS, {
  "ol-copy": guard(async () => {
    await navigator.clipboard.writeText(t("Check the outline of Astwerk project {id}. Read inspect_project with view=structure_check and the entries whose place is in doubt. Hand in your assessment and your findings with suggest_outline. Change nothing yourself.", S.data.project));
    toast(t("Prompt copied"));
  }),
  "ol-open": ({ dataset: { id } }) => { const { topics } = shownIn(), own = Number(id); if (!topics.delete(own)) topics.add(own); repaint(); },
  "ol-find": (el) => {
    const id = Number(el.dataset.id), here = shownIn(), { side: from } = el.closest(".ol-side").dataset, { outline } = S.data.review;
    const { value } = preview(outline, chosenOf(outline).chosen), { view, next } = trial(value);
    here.found = here.found === id ? null : id;
    if (here.found) for (const tree of [view, next]) {
      const node = tree.nodes.get(id);
      if (node) for (const ancestor of pathOf(node)) here.topics.add(ancestor.entry.id);
    }
    repaint();
    if (here.found) $(`.ol-side:not([data-side="${from}"]) .ol-entry.on`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  },
  "ol-retry": guard(async () => { ask("outline"); await reload(); repaint(); }),
  "ol-accept": guard(async el => {
    const { project, review } = S.data;
    if (el.disabled || !el.isConnected || !review?.outline) return;
    const { chosen } = chosenOf(review.outline), { value } = preview(review.outline, chosen);
    const checked = $$("[name=ol-finding]:checked", el.closest(".ol")).map(input => input.value);
    if (!value || !(value.steps > 0) || el.dataset.preview !== value.preview_key || checked.length !== chosen.length ||
        chosen.some((index, at) => checked[at] !== findingId(review.outline, index))) return;
    const { undo_token, changed } = await send({ action: "accept", findings: chosen, expected_revision: project.rev, preview_key: value.preview_key });
    await reload();
    toast(joined(t("Outline changed"), changed.length > 0 && tn(changed.length, "One entry has been changed since and stays as it is", "{n} entries have been changed since and stay as they are")), "", undoing(project.id, undo_token));
  }),
  "ol-discard": guard(async () => {
    const { project, review } = S.data;
    if (chosenOf(review.outline).open.length && !confirm(t("Discard this proposal? Nothing in the project changes."))) return;
    await send({ action: "discard", expected_revision: project.rev });
    await reload();
  }),
});
document.addEventListener("change", ({ target }) => {
  if (target.matches("[name=ol-finding]")) { ask("outline"); repaint(); }
});
