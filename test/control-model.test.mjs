// What the control center works out from the entries of a project.
import assert from "node:assert/strict";
import test from "node:test";
import { attention, criteria, nextSteps, opening, openWork, progress, readingTime } from "../src/web/control/figures.js";
import { TEMPLATES } from "../src/web/control/templates.js";

const NOW = Date.parse("2026-12-21T12:00:00Z"), days = (n) => new Date(NOW - n * 86_400_000).toISOString();
let last = 0;
const entry = (kind, title, more = {}) => ({ id: ++last, kind, title, parent: null, status: ["task", "decision", "question"].includes(kind) ? "open" : null, review: false, updated: days(0), ...more });
const blocks = (from, to, relation = "blocks") => ({ from: from.id, to: to.id, relation });
const titles = (list) => list.map(({ title }) => title);

test("progress counts by state and leaves out what is outdated", () => {
  const { tasks, decisions, questions, entries } = progress([entry("task", "a", { status: "done" }), entry("task", "b", { status: "active" }), entry("task", "c"), entry("task", "old", { certainty: "outdated" }), entry("decision", "d", { status: "done" }), entry("question", "e"), entry("topic", "T")]);
  assert.deepEqual(tasks, { total: 3, done: 1, active: 1, open: 1 });
  assert.deepEqual([decisions.done, questions.open, entries], [1, 1, 6], "topics are structure, not entries");
});

test("a task waits for open entries that block it, and stands in one group only", () => {
  const offers = entry("task", "Offers"), paid = entry("task", "Paid", { status: "done" }), tender = entry("task", "Tender", { status: "active" }), free = entry("task", "Free"), running = entry("task", "Running", { status: "active" });
  const { waiting, active, open, total } = openWork([offers, paid, tender, free, running], [blocks(offers, tender), blocks(paid, free), blocks(offers, running, "relates")]);
  assert.deepEqual(waiting.map(({ task, waitsFor }) => [task.title, titles(waitsFor)]), [["Tender", ["Offers"]]]);
  assert.deepEqual([titles(active), titles(open).sort(), total], [["Running"], ["Free", "Offers"], 4]);
  assert.equal(openWork([offers, tender], [blocks(offers, tender)]).open[0], offers);
  assert.equal(openWork([{ ...offers, certainty: "outdated" }, tender], [blocks(offers, tender)]).waiting.length, 0, "what is outdated holds nothing up");
});

test("attention names the oldest open decisions and questions first", () => {
  const { review, decisions, questions } = attention([entry("note", "n", { review: true }), entry("decision", "new", { updated: days(1) }), entry("decision", "old", { updated: days(5) }), entry("question", "q", { status: "done" })]);
  assert.deepEqual([review.length, titles(decisions), questions.length], [1, ["old", "new"], 0]);
});

test("the next steps follow fixed rules, name their reason and end at the limit", () => {
  const offers = entry("task", "Offers"), a = entry("task", "A"), b = entry("task", "B"), ask = entry("question", "Who?");
  const items = [offers, a, b, entry("decision", "Newer", { updated: days(1) }), entry("decision", "Older", { updated: days(9) }), ask, entry("note", "By an AI", { review: true }), entry("task", "Idle", { status: "active", updated: days(30) })];
  const links = [blocks(offers, a), blocks(offers, b)], steps = (more = {}, limit = 10) => nextSteps({ items, links, vision: "", rules: "", now: NOW, ...more }, limit), keys = (...args) => steps(...args).map(({ key }) => key), step = (key) => steps().find((each) => each.key === key);
  assert.deepEqual(keys(), ["vision", "review", "unblock", "decide", "rules", "stale", "question", "loose"]);
  assert.equal(nextSteps({ items, links, vision: "", rules: "", now: NOW }).length, 5);
  assert.deepEqual([step("unblock").data, step("unblock").why], [{ id: offers.id }, "2 tasks are waiting for it."]);
  assert.match(step("decide").title, /Older/);
  assert.match(step("stale").why, /30 days/);
  assert.ok(steps().every(({ title, why, act }) => title && why && act));
  assert.ok(!keys({ vision: null, rules: null }).some((key) => ["vision", "rules"].includes(key)), "what is still loading asks for nothing");
  assert.ok(!keys({ vision: "There is one." }).some((key) => ["vision", "rules"].includes(key)), "rules belong to the beginning");
  assert.ok(!keys({ rules: "## A draft" }).includes("rules"));
  assert.ok(!keys({ links: [...links, blocks(ask, a), blocks(ask, b), blocks(ask, offers)] }).includes("question"), "a question that holds up most is already named");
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
