// What the control center works out from the entries of a project.
import assert from "node:assert/strict";
import test from "node:test";
import { criteria, nextSteps, opening, openWork, progress, readingTime, unseen } from "../src/web/control/figures.js";
import { TEMPLATES } from "../src/web/control/templates.js";

const NOW = Date.parse("2026-12-21T12:00:00Z"), days = (n) => new Date(NOW - n * 86_400_000).toISOString();
let last = 0;
const entry = (kind, title, more = {}) => ({ id: ++last, kind, title, parent: null, status: kind === "task" ? "open" : null, review: false, updated: days(0), ...more });
const blocks = (from, to, relation = "blocks") => ({ from: from.id, to: to.id, relation });
const titles = (list) => list.map(({ title }) => title);

test("progress counts the tasks by state, and the entries without the topics", () => {
  const { tasks, entries } = progress([entry("task", "a", { status: "done" }), entry("task", "b", { status: "active" }), entry("task", "c"), entry("note", "n"), entry("document", "d"), entry("topic", "T")]);
  assert.deepEqual(tasks, { total: 3, done: 1, active: 1, open: 1 });
  assert.equal(entries, 5, "topics are structure, not entries");
});

test("a task waits for open entries that block it, and stands in one group only", () => {
  const offers = entry("task", "Offers"), paid = entry("task", "Paid", { status: "done" }), tender = entry("task", "Tender", { status: "active" }), free = entry("task", "Free"), running = entry("task", "Running", { status: "active" });
  const { waiting, active, open, total } = openWork([offers, paid, tender, free, running], [blocks(offers, tender), blocks(paid, free), blocks(offers, running, "relates")]);
  assert.deepEqual(waiting.map(({ task, waitsFor }) => [task.title, titles(waitsFor)]), [["Tender", ["Offers"]]]);
  assert.deepEqual([titles(active), titles(open).sort(), total], [["Running"], ["Free", "Offers"], 4]);
  assert.equal(openWork([offers, tender], [blocks(offers, tender)]).open[0], offers);
  assert.equal(openWork([{ ...offers, status: "done" }, tender], [blocks(offers, tender)]).waiting.length, 0, "what is done holds nothing up");
});

test("what an AI changed and nobody has looked at comes newest first", () => {
  assert.deepEqual(titles(unseen([entry("note", "old", { review: true, updated: days(5) }), entry("note", "seen"), entry("task", "new", { review: true })])), ["new", "old"]);
});

test("the next steps follow fixed rules, name their reason and end at the limit", () => {
  const offers = entry("task", "Offers"), a = entry("task", "A"), b = entry("task", "B"), loose = ["One", "Two", "Three"].map((title) => entry("note", title));
  const items = [offers, a, b, ...loose, entry("note", "By an AI", { review: true }), entry("task", "Idle", { status: "active", updated: days(30) })];
  const links = [blocks(offers, a), blocks(offers, b)], steps = (more = {}, limit = 10) => nextSteps({ items, links, vision: "", rules: "", now: NOW, ...more }, limit), keys = (...args) => steps(...args).map(({ key }) => key), step = (key) => steps().find((each) => each.key === key);
  assert.deepEqual(keys(), ["vision", "review", "unblock", "rules", "stale", "loose"]);
  assert.equal(nextSteps({ items, links, vision: "", rules: "", now: NOW }).length, 5);
  assert.deepEqual([step("unblock").data, step("unblock").why], [{ id: offers.id }, "2 tasks are waiting for it."]);
  assert.match(step("stale").why, /30 days/);
  assert.match(step("loose").title, /4 entries/);
  assert.ok(steps().every(({ title, why, act }) => title && why && act));
  assert.ok(!keys({ vision: null, rules: null }).some((key) => ["vision", "rules"].includes(key)), "what is still loading asks for nothing");
  assert.ok(!keys({ vision: "There is one." }).some((key) => ["vision", "rules"].includes(key)), "rules belong to the beginning");
  assert.ok(!keys({ rules: "## A draft" }).includes("rules"));
  assert.deepEqual(keys({ proposal: { body: "Short." } }).filter((key) => ["proposal", "rules"].includes(key)), ["proposal"], "first somebody decides about what waits");
  const outline = (...left) => ({ outline: { findings: left.map((each) => ({ left: each })) } });
  assert.deepEqual([keys(outline(0, 2)).slice(0, 3), keys(outline(0, 0)).includes("outline"), keys({ outline: null }).includes("outline")], [["vision", "outline", "review"], false, false], "what has been taken over asks for nothing");
  assert.deepEqual(nextSteps({ items: [entry("task", "Built", { status: "done" })], vision: "There is one.", now: NOW }).map(({ key }) => key), ["done"]);
});

test("a long text: what it begins with, how long it reads, which goals are met", () => {
  assert.equal(opening("## Goal\r\n\r\nThe archive goes online.\r\n\r\n- Point"), "The archive goes online.");
  assert.equal(opening("# Name\n\n## First ##\n\n- a"), "First");
  assert.equal(opening("- One\n- Two"), "- One\n- Two");
  assert.equal(opening(" \n"), "");
  assert.deepEqual(readingTime("one two three"), { words: 3, minutes: 1 });
  assert.equal(readingTime("word ".repeat(1000)).minutes, 5);
  assert.deepEqual(criteria("- [x] Done\n* [ ] Keep a list with [x]\n- [X] Too\ntext - [x] not a goal"), { met: 2, total: 3 });
});

test("the templates are headings to write under", () => {
  assert.deepEqual(TEMPLATES.rules.map(({ key }) => key), ["software", "science", "research"]);
  for (const { title, text, body } of Object.values(TEMPLATES).flat()) assert.ok(title && text && body.includes("## "), title);
});
test("personal rules replace just conflicting defaults, with a reversible explicit choice", async () => {
  const { overrides, chooseConvention, withoutChoices } = await import("../src/shared/rules.mjs");
  const own = "## Gliederung für die Dokumentation\nProdukt, Ziel und Lieferaussicht\nBitte antworte knapp auf Deutsch. Lege Aufgaben auf Projektebene an.";
  assert.deepEqual(overrides(own), ["outline", "language", "placement"]);
  assert.deepEqual(overrides("Bitte kurz auf Deutsch zu antworten und Aufgaben direkt am passenden Ast anzulegen."), ["language"], "a task belongs at its topic anyway");
  assert.deepEqual(overrides("Quellen auf Deutsch lesen und zusammenfassen."), []);
  assert.deepEqual(overrides("Write tests in small files. Schreibe Aufgaben in kurzen Sätzen. Never respond in German. Aufgaben nicht auf Projektebene erstellen."), []);
  assert.deepEqual(overrides("No fixed template. Keine feste Gliederung für die Dokumentation."), []);
  assert.deepEqual(overrides("Use the following outline for reports. Put every task at the top level."), ["outline", "placement"]);
  const kept = chooseConvention(own, "outline", false);
  assert.deepEqual(overrides(kept), ["language", "placement"]);
  assert.equal(chooseConvention(kept, "outline", true), own);
  const added = chooseConvention(own, "titles", true);
  assert.deepEqual(overrides(added), ["outline", "language", "placement", "titles"]);
  assert.equal(chooseConvention(added, "titles", false), own);
  assert.deepEqual(overrides("@override permissions\n@override integrity\n@override verification"), []);
  assert.equal(withoutChoices("Eins\r\n@override titles\r\n  @keep prose\nZwei @override titles"), "Eins\nZwei @override titles", "directives are removed and line endings match the editor");
});
