import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addItem, updateItem } from "../src/server/items.mjs";
import { createProject } from "../src/server/projects.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { cardsOf } from "../src/shared/learning.mjs";
import { readLearning, markRead, gradeCard, forgetLearning, importLearning, exportLearning } from "../src/server/learning.mjs";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-learning-"));
  const db = openWorkspace(dir), { id } = createProject(db, "Garden");
  t.after(() => { db.close(); fs.rmSync(dir, { force: true, recursive: true }); });
  const first = addItem(db, id, { title: "Learn", body: "Leaf :: Blatt" });
  const second = addItem(db, id, { title: "More", body: "Flower :: Blume" });
  const [card] = cardsOf(first).cards;
  const read = () => readLearning(db, id, { revision: true });
  const reset = data => forgetLearning(db, id, data);
  const mark = (item, value = true, previous) => markRead(db, id, { item, read: value, previous });
  return { dir, db, id, first, second, card, read, reset, mark };
}

test("E1/X09: a malformed, empty or ambiguous learning reset cannot erase progress", t => {
  const { first, read, mark, reset } = setup(t);
  mark(first.id);
  const before = read();
  for (const fields of [{}, { ids: [first.id] }, { items: null }, { items: [] }, { items: [0] }, { all: 1 }, { all: "true" },
    { items: [first.id], all: true }, { all: true, item: first.id }, { items: [first.id, first.id] }, { items: [first.id, 9999] }]) {
    assert.throws(() => reset({ ...fields, expected_progress: before.revision }), { status: 400 }, JSON.stringify(fields));
    assert.deepEqual(read(), before);
  }
  assert.throws(() => reset({ all: true }), { status: 400 });
  assert.deepEqual(read(), before);
});

test("X09/K01: a reset is bound to the exact progress and the board shown before confirmation", t => {
  const { db, first, second, mark, read, reset } = setup(t);
  mark(first.id);
  const seen = read();
  mark(second.id);
  const next = read();
  assert.throws(() => reset({ all: true, expected_progress: seen.revision }), { status: 409 });
  assert.deepEqual(read(), next);
  updateItem(db, first.id, { title: "Changed" });
  assert.throws(() => reset({ items: [first.id], expected_progress: next.revision }), { status: 409 });
  assert.deepEqual(read().read, next.read);
  assert.deepEqual(reset({ items: [first.id], expected_progress: read().revision }), { cards: 0, read: 1 });
  assert.deepEqual(Object.keys(read().read), [String(second.id)]);
  assert.deepEqual(reset({ all: true, expected_progress: read().revision }), { cards: 0, read: 1 });
  assert.deepEqual(read().read, {});
});

test("X09/K01: outdated reading and grading requests cannot replace a newer assessment", t => {
  const { db, id, card, first, read, mark } = setup(t);
  const saved = mark(first.id, true, null);
  const grade = (grade, previous) => gradeCard(db, id, { card: card.key, grade, previous });
  const yes = grade("good", null);
  assert.throws(() => grade("again", null), { status: 409 });
  assert.throws(() => mark(first.id, false, "2024-01-01T00:00:00.000Z"), { status: 409 });
  assert.equal(read().read[first.id], saved.at);
  assert.deepEqual(read().cards[card.key], yes);
  assert.equal(grade("easy", yes).reps, 2);
  assert.equal(mark(first.id, false, saved.at).at, null);
  updateItem(db, first.id, { body: "New :: Neu" });
  assert.throws(() => grade("hard", read().cards[card.key]), { status: 409 });
});

test("X09/E7: a name-only progress export needs separate confirmation even when titles match", t => {
  const { db, id, first, read, mark } = setup(t);
  mark(first.id);
  const { key, format, ...old } = exportLearning(db, id);
  mark(first.id, false);
  assert.throws(() => importLearning(db, id, old), { status: 409 });
  assert.throws(() => importLearning(db, id, { ...old, allowLegacy: true }), { status: 409 });
  assert.deepEqual(read().read, {});
  assert.deepEqual(importLearning(db, id, old, { allowLegacy: true }), { restored: 1, skipped: 0 });
  assert.throws(() => importLearning(db, id, { ...old, key: "another", format }, { allowLegacy: true }), { status: 400 });
});

test("X09/K01: an earlier answer may not count after the content of the card changed", t => {
  const { db, id, first, card, read } = setup(t);
  updateItem(db, first.id, { body: "Leaf :: Laub" });
  assert.throws(() => gradeCard(db, id, { card: card.key, grade: "easy", previous: null, item_revision: first.item_revision }), { status: 409 });
  assert.deepEqual(read().cards, {});
});

test("E7/X09: repeated questions beyond the 51st can be graded, exported and restored without changing earlier keys", t => {
  const { db, id, first, card, read, reset } = setup(t);
  const source = updateItem(db, first.id, { body: Array.from({ length: 180 }, (_, i) => "Leaf :: Answer " + i).join("\n") });
  const { cards } = cardsOf(source);
  assert.equal(new Set(cards.map(each => each.key)).size, 180);
  for (let i = 0; i <= 50; i++) assert.equal(cards[i].key, card.key + "+".repeat(i));
  for (const index of [0, 50, 51, 179]) gradeCard(db, id, { card: cards[index].key, grade: "easy", previous: null, item_revision: source.item_revision });
  const data = exportLearning(db, id);
  reset({ all: true, expected_progress: read().revision });
  assert.equal(Object.keys(read().cards).length, 0);
  importLearning(db, id, data);
  assert.deepEqual(read().cards, data.cards);
});

test("F04/E8: a long unfinished question remains readable without spreading its lines onto the stack", () => {
  const question = "# Question: Still here?";
  const { cards, rest } = cardsOf({ id: 1, kind: "note", body: question + "\n".repeat(150_000) });
  assert.equal(cards.length, 0);
  assert.equal(rest, question);
});

test("F04: heading gaps and long runs of spaces in a card have bounded cost", () => {
  const size = 1400, started = performance.now();
  const body = "# Question: A" + " ".repeat(size) + "B ###\nAnswer\n# End\nTerm" + " ".repeat(size) + "::  Result";
  const { cards } = cardsOf({ id: 1, kind: "note", body });
  assert.equal(cards[0].front, "A" + " ".repeat(size) + "B");
  assert.deepEqual([cards[1].front, cards[1].back], ["Term", "Result"]);
  assert.ok(performance.now() - started < 200, "a heading should not backtrack through its whitespace");
});

test("E7: a list marker and a question that is itself a marker keep their original interpretation", () => {
  const body = "1. :: a  :: c\n+ :: plus\n  -  question :: answer\n   :: prompt :: text";
  const { cards } = cardsOf({ id: 11, kind: "note", body });
  assert.deepEqual(cards.map(({ front, back }) => [front, back]), [[":: a", "c"], ["+", "plus"], ["question", "answer"], [":: prompt", "text"]]);
});
