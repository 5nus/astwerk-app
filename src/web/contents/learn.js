// Learning: a branch of the map as a path to walk. Its entries are read in the order of the tree, and every
// question, choice and exercise in their texts becomes a card that returns when it is about to be forgotten.
// Nothing is copied out of the entries. What somebody has read and knows is theirs alone and stored apart
// from the project.
import { $, $$, ACTIONS, PROJECT_MIB, S, api, area, ask, download, draw, entryLine, formatDate, gather, go, guard, html, hueOf, icon, insertItem, item, jsonFile, kids, kindIcon, msg, notice, openDialog, patchEntry, pathOf, popMenu, reason, reload, render as show, rich, saveAndReload, t, tc, tn, toast } from "../core.js";
import { openItem, startCompose } from "../parts.js";
import { newer } from "../../shared/basis.mjs";
import { GRADES, schedule } from "../../shared/learning.mjs";
import { cardsIn, course, endOfDay, sitting, standing } from "./practice.js";
import { words } from "./present.js";
import { outline, under } from "./writing.js";

/** { project, cards: { key: state }, read: { id: time } }; without cards while it is fetched, `failed` says why it could not be. */
let known = null, loading = 0;
const current = state => !!state && state.project === S.data?.project.id && state.generation === S.data?.generation;
async function load() {
  if (!S.data) return;
  const { project: { id: project }, generation } = S.data, mine = ++loading, scope = { project, generation };
  if (!current(known)) known = scope;
  const found = await api("GET", `/api/projects/${project}/learning`).catch((failed) => ({ failed }));
  if (mine !== loading || !current(scope)) return;
  if (!found.failed && found.generation !== generation) return reload();
  known = { ...scope, ...found };
  if (S.view === "learn") show();
}
const way = () => course(outline(kids, S.topic, (entry) => area(entry) !== "todo"), item(S.topic) ?? null);
const toRead = (parts) => parts.flatMap(({ steps }) => steps).filter(({ reads }) => reads);
const isRead = ({ entry }) => !!known.read[entry.id];
const cardLine = (n) => tn(n, "{n} Card", "{n} Cards");

// ── The page ────────────────────────────────────────────────

function step({ entry, cards, reads }) {
  const { id, kind, title } = entry, at = known.read[id], { due, fresh } = standing(cards, known.cards), tasks = cards.filter(({ type }) => type === "exercise").length, asks = cards.length - tasks;
  return html`<li class="ln-step${at && " read"}${S.open === id && " active"}" data-key="${id}">
    ${reads ? html`<button type="button" class="ln-check" role="checkbox" aria-checked="${!!at}" data-act="learn-read" data-id="${id}" title="${at ? t("Mark as unread") : t("Mark as read")}" aria-label="${t("Read {title}", { title })}">${icon("check", 13)}</button>` : html`<span class="ln-check none"></span>`}
    <button type="button" class="ln-open" data-act="open" data-id="${id}"><span class="k-${kind}">${icon(kindIcon(entry), 16)}</span><span>${title}</span>${at && newer(entry.updated, at) && html`<em>${t("changed since then")}</em>`}</button>
    ${cards.length > 0 && html`<button type="button" class="ln-cards${due + fresh > 0 && " open"}" data-act="learn-start" data-id="${id}" title="${t("Study these cards")}">${[asks > 0 && cardLine(asks), tasks > 0 && tn(tasks, "{n} Exercise", "{n} Exercises")].filter(Boolean).join(", ")}</button>`}</li>`;
}
const part = (several) => ({ topic, path, steps }) => {
  const cards = cardsIn([{ steps }]), texts = steps.filter(({ reads }) => reads), now = several && topic ? sitting(cards, known.cards).length : 0;
  return html`<section class="ln-part" data-key="${topic?.id}" style="--h:${topic ? hueOf(topic.id) : 230}"><header><h2>${topic ? html`<button type="button" data-act="learn" data-id="${topic.id}">${path.slice(0, -1).map((title) => html`<span>${title} › </span>`)}${topic.title}</button>` : t("Project level")}</h2>
    <span class="ln-state">${[texts.length > 0 && t("{read} of {total} read", { read: texts.filter(isRead).length, total: texts.length }), cards.length > 0 && t("{done} of {total} mastered", { done: standing(cards, known.cards).settled, total: cards.length })].filter(Boolean).join(" · ")}</span>
    ${now > 0 && html`<button type="button" class="btn small" data-act="learn-start" data-topic="${topic.id}">${t("Study {cards}", { cards: cardLine(now) })}</button>`}</header>
    <ol>${steps.map(step)}</ol></section>`;
};

export function render(view) {
  const { id: project } = S.data.project;
  if (!current(known)) load();
  if (!known.cards) return draw(view, html`<div class="learn-page topic-page" data-key="learn-${project}"><header class="page-head"><h1>${t("Learn")}</h1></header>
    ${known.failed && notice({ tone: "error", title: t("Your learning progress could not be loaded"), detail: reason(known.failed), retry: true })}</div>`);
  const parts = way(), cards = cardsIn(parts), texts = toRead(parts), { due, fresh, settled } = standing(cards, known.cards), now = sitting(cards, known.cards).length, read = texts.filter(isRead).length;
  const next = texts.find((each) => !isRead(each))?.entry, soon = cards.map(({ key }) => known.cards[key]?.due).filter((each) => each > endOfDay()).sort()[0];
  const figure = (label, value) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`, share = (n, total) => rich("{n}<small> of {total}</small>", { n, total });
  // A new branch starts at the top. Keep the header and its keyboard focus across branches.
  const previous = $(".learn-page", view);
  if (previous && previous.dataset.branch !== String(S.topic ?? "")) previous.scrollTop = 0;
  draw(view, html`<div class="learn-page topic-page" data-key="learn-${project}" data-branch="${S.topic}">
    <header class="ln-head"><div class="page-head"><h1>${t("Learn")}</h1><p>${S.topic === null ? rich("<bdi>The whole project</bdi> Read the material, then practice. Your progress is private and does not change the entries.")
      : rich("<bdi>“{topic}”</bdi> Read the material, then practice. Your progress is private and does not change the entries.", { topic: item(S.topic).title })}</p></div>
      <button type="button" class="btn small" data-act="learn-add">${icon("plus", 15)} ${t("Add cards")}</button></header>
    ${parts.length > 0 && html`<div class="ln-now"><dl>${figure(t("Due today"), due)}${figure(t("New"), fresh)}${figure(t("Mastered"), share(settled, cards.length))}${figure(tc("feature", "Read"), share(read, texts.length))}</dl>
      <div class="ln-go">${now ? html`<button type="button" class="btn primary" data-act="learn-start">${t("Study {cards}", { cards: cardLine(now) })}</button>`
        : cards.length > 0 && html`<p>${t("You’ve reviewed all cards due today.")}${soon && ` ${t("Next review on {date}.", { date: formatDate(soon, { day: "numeric", month: "long" }) })}`}</p>`}
        ${next && html`<button type="button" class="btn ln-next" data-key="next" data-act="learn-next" data-id="${next.id}">${S.open === next.id ? t("Mark as read and continue") : read ? rich("Read more: <span>{title}</span>", next) : rich("Start reading: <span>{title}</span>", next)}</button>`}</div></div>`}
    ${!cards.length && html`<div class="ln-how"><p>${rich("<b>No cards yet.</b> Astwerk turns your text into cards. Use a line like <code>Term :: Definition</code>, a heading <code>### Question:…</code> with the answer below, or a note whose title asks and whose text answers.")}</p>
      <div class="row-btns"><button type="button" class="btn small" data-act="learn-order">${t("Ask an AI to write cards…")}</button><button type="button" class="btn small" data-act="learn-write">${t("Write your own cards…")}</button></div></div>`}
    ${parts.length ? parts.map(part(parts.filter(({ steps }) => steps.some((each) => each.cards.length)).length > 1)) : html`<div class="ct-empty">${icon("folder", 26)}<p>${t("Add some material to start learning.")}</p></div>`}</div>`);
}
document.addEventListener("click", ({ target }) => { if (target.closest(".learn-page [data-retry]")) load(); });

// ── A sitting ───────────────────────────────────────────────

const NAMES = { again: msg("Again"), hard: msg("Hard"), good: msg("Good"), easy: msg("Easy") };
const inTime = (days) => (!days ? t("right away") : days < 31 ? tn(days, "{n} Day", "{n} Days") : days < 360 ? tn(Math.round(days / 30), "{n} Month", "{n} Months") : t("1 year"));
const shuffled = (list) => list.map((each) => [Math.random(), each]).sort(([a], [b]) => a - b).map(([, each]) => each);

/** One card alone over the whole window: it asks, shows the answer, and the person says how well they knew it. */
function sit(cards) {
  if (!cards.length || $(".sitting")) return;
  const opener = document.activeElement, state = known, box = Object.assign(document.createElement("dialog"), { className: "sitting", ariaLabel: t("Study cards") });
  let queue, total, done, missed, card, entry, options, shown, busy = false, turn = 0;

  const face = ({ type, front, task, back }) => html`<article class="st-card" data-key="${turn}" style="--h:${hueOf(entry.id)}"><small>${{ card: t("Question"), choice: t("Selection"), exercise: t("Exercise") }[type]}</small>
    <div class="st-front md">${words(entry, front)}</div>
    ${type === "choice" && html`<div class="st-options" role="group" aria-label="${t("Answers")}">${options.map(({ text, right, on }, n) => html`<label ${shown && (right || on) && html`class="${right ? "right" : "wrong"}" data-said="${!right ? t("incorrect") : on ? t("correct") : t("also correct")}"`}>
      <input type="${options.filter((each) => each.right).length > 1 ? "checkbox" : "radio"}" name="st-option" data-n="${n}" ${on && "checked"} ${shown && "disabled"}><kbd>${n + 1}</kbd><span class="md">${words(entry, text)}</span></label>`)}</div>`}
    ${type === "exercise" && html`${task && html`<div class="md">${words(entry, task)}</div>`}<textarea rows="4" aria-label="${t("Your solution")}" placeholder="${t("Your solution, for comparison")}" ${shown && "readonly"}></textarea>`}
    ${shown && html`${(back || type === "exercise") && html`<div class="st-back md">${back ? words(entry, back) : html`<p class="muted">${t("No solution was provided for this exercise.")}</p>`}</div>`}
      <button type="button" class="st-from" data-do="source" title="${t("Open entry")}">${icon(kindIcon(entry), 14)}<span>${pathOf(entry.id)}</span></button>`}</article>`;
  const more = () => sitting(cardsIn(way()), known.cards);
  function end() {
    const left = more().length;
    return [html`<div class="st-end"><h2>${t("Well done")}</h2><p>${missed ? tn(total, "Completed one card, repeats: {missed}.", "Completed {n} Cards, repeats: {missed}.", { missed }) : tn(total, "Completed one card.", "Completed {n} Cards.")} ${left ? t("More new cards are available.") : t("Today’s cards will return when they are due for review.")}</p></div>`,
      html`${left > 0 && html`<button type="button" class="btn" data-do="more">${t("Study {cards} more", { cards: cardLine(left) })}</button>`}<button type="button" class="btn primary" data-do="close">${t("Finished")}</button>`];
  }
  const grades = () => html`<div class="st-grades" role="group" aria-label="${t("How well did you remember the answer?")}">${GRADES.map((name, n) => html`<button type="button" class="btn" data-grade="${name}" title="${t("Key {n}", { n: n + 1 })}"><b>${t(NAMES[name])}</b><small>${inTime(schedule(known.cards[card.key] ?? null, name, new Date().toISOString()).days)}</small></button>`)}</div>`;

  function look() {
    const n = card ? done.size : total, [stage, foot] = !card ? end() : [face(card), shown ? grades() : html`<button type="button" class="btn primary" data-do="show">${{ card: t("Show answer"), choice: t("Review"), exercise: t("Show solution") }[card.type]}</button>`];
    draw(box, html`<header><div class="st-line" role="progressbar" aria-label="${t("Progress")}" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${n}"><i style="width:${card ? (n / total) * 100 : 100}%"></i></div><span class="st-at">${t("{n} of {total}", { n, total })}</span>
      <button type="button" class="btn ghost icon-only" data-do="close" title="${t("End session (Esc)")}" aria-label="${t("Finish")}">${icon("x", 18)}</button></header><div class="st-stage" aria-live="polite">${stage}</div><footer>${foot}</footer>`);
    // The likely next key is under the finger: Enter shows, Enter again takes the fitting grade.
    $(!card ? "footer .primary" : !shown ? (card.type === "exercise" ? "textarea" : "[data-do=show]") : `[data-grade=${options.every(({ right, on }) => right === on) ? "good" : "again"}]`, box).focus();
  }
  function take() {
    // An entry can be deleted while its cards wait.
    while ((card = queue.shift()) && !(entry = item(card.item))) total--;
    options = shuffled(card?.options ?? []).map((option) => ({ ...option, on: false }));
    shown = false;
    turn++;
    look();
    $(".st-stage", box).scrollTop = 0;
  }
  const begin = (list) => { queue = [...list]; total = list.length; done = new Set(); missed = 0; take(); };
  const reveal = () => { shown = true; look(); };
  const grade = guard(async (name) => {
    if (busy) return;
    busy = true;
    try {
      state.cards[card.key] = await record(state, "card", { card: card.key, grade: name, item_revision: entry.item_revision, previous: state.cards[card.key] ?? null });
    } catch (error) {
      if (error.status === 409) box.close();
      throw error;
    } finally { busy = false; }
    if (!current(state) || !box.open) return;
    // What was forgotten comes back in the same sitting.
    if (name === "again") { missed++; queue.splice(4, 0, card); } else done.add(card.key);
    take();
  });
  const does = { close: () => box.close(), show: reveal, more: () => begin(more()), source: () => { box.close(); openItem(entry.id); } };
  box.addEventListener("click", (e) => {
    const { grade: name, do: what } = e.target.closest("button")?.dataset ?? {};
    if (name) grade(name); else does[what]?.();
  });
  box.addEventListener("change", ({ target }) => { if (target.name === "st-option") for (const { dataset: { n }, checked } of $$("[name=st-option]", box)) options[n].on = checked; });
  box.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.altKey || !card || e.target.matches("textarea")) return;
    const n = Number(e.key) - 1;
    if (shown && GRADES[n]) grade(GRADES[n]);
    else if (!shown && options[n]) $(`[data-n="${n}"]`, box).click();
    else if (!shown && e.key === "Enter" && e.target.name === "st-option") reveal();
    else return;
    e.preventDefault();
  });
  box.addEventListener("close", () => {
    box.remove();
    if (S.view === "learn") show();
    (opener?.isConnected ? opener : $('.learn-page [data-act="learn-start"]'))?.focus({ preventScroll: true });
  });
  document.body.append(box);
  box.showModal();
  begin(cards);
}

// ── Cards of one's own ──────────────────────────────────────

// Never choose a deck from a snapshot that predates a confirmed card.
const stale = new WeakSet();
/** Question after question into one document of the branch, as Markdown anyone can go on writing. */
async function write() {
  if (stale.has(S.data)) {
    const { project: { id } } = S.data, topic = S.topic;
    await reload();
    if (S.view !== "learn" || S.data?.project.id !== id || S.topic !== topic || stale.has(S.data)) return;
  }
  const scope = S.topic, title = t("Flashcards: {topic}", { topic: item(scope)?.title ?? S.data.project.name }), where = t("Save in “{title}”.", { title });
  let written = 0, refreshed;
  const save = async (choice) => {
    const front = $("#lw-front").value.replace(/\s+/g, " ").trim(), back = $("#lw-back").value.trim();
    if (!front || !back) return false;
    const text = `${t("### Question: {question}", { question: front })}\n\n${under(back, 3)}\n`, deck = kids(scope).find((entry) => entry.kind === "document" && !entry.file && entry.title === title);
    const snapshot = S.data;
    refreshed = await saveAndReload(deck
      ? patchEntry(deck.id, { body: `${deck.body.trimEnd()}\n\n${text}`, expected_revision: deck.item_revision })
      : insertItem({ kind: "document", title, body: text, parent: scope }));
    if (!refreshed) stale.add(snapshot);
    if (!refreshed || choice === "last") return true;
    $("#dialog .hint").textContent = `${where} ${t("Saved {cards}.", { cards: cardLine(++written) })}`;
    $('#dialog [value="cancel"]').textContent = t("Finished");
    $("#dialog form").reset();
    $("#lw-front").focus();
    return false;
  };
  const choice = await openDialog(html`<h2>${t("Write a card")}</h2><p class="hint" role="status">${where}</p>
    <label class="dlg-field">${t("Question")}<input id="lw-front" required maxlength="300" autocomplete="off"></label>
    <label class="dlg-field">${t("Answer")}<textarea id="lw-back" rows="5" required placeholder="${t("Use - [x] and - [ ] for multiple-choice answers.")}"></textarea></label>
    <div class="actions"><button value="cancel" formnovalidate class="btn">${t("Cancel")}</button><button value="last" class="btn">${t("Save")}</button><button value="go" class="btn primary">${t("Save and continue")}</button></div>`, false, save);
  if (choice === "last" && refreshed) toast(t("Card saved"));
}

async function record(state, action, body) {
  if (!current(state)) throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
  try { return await api("PUT", `/api/projects/${state.project}/learning/${action}`, body, undefined, state.generation); }
  catch (error) {
    if (error.status === 409 && current(state)) await load();
    throw error;
  }
}
const setRead = async (id, read) => {
  const state = known;
  const { at } = await record(state, "read", { item: id, read, previous: state.read[id] ?? null });
  if (at) state.read[id] = at; else delete state.read[id];
};
const sameProgress = (a, b) => ["read", "cards"].every(key => Object.keys(a[key]).length === Object.keys(b[key]).length &&
  Object.keys(a[key]).every(id => JSON.stringify(a[key][id]) === JSON.stringify(b[key][id])));
/** It stays reachable until somebody has chosen a file. */
let picker;

Object.assign(ACTIONS, {
  learn: ({ dataset: { id } }) => { load(); return go("learn", Number(id) || null); },
  "learn-start": guard(async ({ dataset: { id, topic } }) => {
    const state = known;
    const cards = cardsIn(way().filter((each) => !topic || each.topic?.id === Number(topic))).filter((card) => !id || card.item === Number(id)), due = sitting(cards, known.cards);
    // The cards of one entry can always be gone through, also when none is due.
    const chosen = due.length || !id ? due : cards;
    await gather([...new Set(chosen.map((card) => item(card.item).body))]);
    if (current(state) && state === known) sit(chosen);
  }),
  "learn-read": guard(async ({ dataset: { id } }) => { await setRead(Number(id), !known.read[id]); show(); }),
  // Opening the next entry means that the one lying open was read to its end.
  "learn-next": guard(async ({ dataset: { id } }) => {
    if (S.open !== Number(id)) return openItem(Number(id));
    await setRead(Number(id), true);
    const next = toRead(way()).find((each) => !isRead(each));
    if (next) openItem(next.entry.id); else show();
  }),
  "learn-add": (el) => popMenu(el, [
    { label: t("Ask an AI to write cards…"), icon: "sparkle", act: "learn-order" }, { label: t("Write your own cards…"), icon: "edit", act: "learn-write" }, "-",
    { label: t("Export learning progress"), icon: "download", act: "learn-save" }, { label: t("Import learning progress…"), icon: "upload", act: "learn-import" }, { label: t("Reset learning progress…"), icon: "back", act: "learn-reset", danger: true },
  ]),
  "learn-order": () => startCompose({ scope: S.topic, form: "cards" }),
  "learn-write": guard(write),
  "learn-save": guard(async () => {
    const data = await api("GET", `/api/projects/${S.data.project.id}/learning/export`);
    download(`${t("Learning progress")} ${data.project.replace(/[\\/:*?"<>|]+/g, " ")}.json`, JSON.stringify(data), "application/json");
  }),
  "learn-import": () => {
    const state = known, { name } = S.data.project, limit = Math.min(100, PROJECT_MIB);
    picker = Object.assign(document.createElement("input"), { type: "file", accept: ".json,application/json" });
    const selected = picker;
    selected.onchange = guard(async () => {
      const [file] = selected.files;
      if (!file) return;
      if (file.size > limit * 1024 * 1024) throw new Error(t("Choose a file up to {limit} MiB.", { limit }));
      let result;
      const data = await jsonFile(file, t("Invalid learning progress file."));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(t("Invalid learning progress file."));
      const legacy = !Object.hasOwn(data, "format") && !Object.hasOwn(data, "key");
      if (!current(state) || $("#dialog").open) throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
      if (!await ask(t("Import learning progress?"), html`${legacy && html`<p role="alert">${t("This file has no project key. Check that the progress belongs to this project before importing.")}</p>`}<p>${t("Import matching cards and reading progress into “{project}”? Newer progress will be kept.", { project: name })}</p>`, t("Import"),
        { save: async () => { result = await record(state, legacy ? "import?confirm_legacy=1" : "import", data); } })) return;
      await load();
      toast(t("Restored {restored}, skipped {skipped}.", result));
    });
    picker.click();
  },
  "learn-reset": guard(async () => {
    const state = known, branch = S.topic, board = S.data;
    const items = way().flatMap(({ steps }) => steps.map(({ entry }) => entry.id)), entries = entryLine(items.length), topic = item(branch)?.title;
    const before = await api("GET", `/api/projects/${state.project}/learning`);
    if (S.data !== board || S.topic !== branch || S.view !== "learn" || $("#dialog").open || !current(state) ||
        before.generation !== state.generation || before.project_revision !== board.project.rev || !sameProgress(state, before)) {
      if (current(state)) {
        if (before.generation !== state.generation || before.project_revision !== board.project.rev) await reload();
        await load();
      }
      throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
    }
    const selection = branch === null ? { all: true } : { items };
    if (!await ask(t("Reset learning progress?"), html`<p>${topic ? t("Reset all cards and reading progress under “{topic}” ({entries})? Your entries will stay unchanged.", { topic, entries })
      : t("Reset all cards and reading progress in this project ({entries})? Your entries will stay unchanged.", { entries })}</p>`, t("Reset"), { danger: true })) return;
    await record(state, "reset", { ...selection, expected_progress: before.revision });
    await load();
    toast(t("Learning progress reset"));
  }),
});
