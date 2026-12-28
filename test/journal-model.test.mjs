// What the log and the journal make of the events of a project.
import assert from "node:assert/strict";
import test from "node:test";
import { textChange } from "../src/server/change-preview.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { KINDS, RELATIONS } from "../src/shared/vocabulary.mjs";
import { actorName, dayKey, describe, editSpans, enter, feed, fieldLines, operationName, outcomeName, readBy, reasons, stageName, tally } from "../src/web/control/journal-model.js";

const at = (hour, minute = 0, day = 21) => new Date(2026, 11, day, hour, minute).toISOString();
const event = (id, fields) => ({ id, at: at(12), changed: true, contentChanged: true, outcome: "ok", channel: "mcp", actor: "Claude (MCP)", client: null, purpose: null, reason: null, version: null, ...fields });
const change = (op, item, more = {}) => ({ op, item, kind: "note", title: `N${item}`, fields: [], ...more }), version = (...changes) => ({ total: changes.length, changes });
const record = (versions = {}) => ({ days: [], told: new Set(), versions });
const groups = ({ days }) => days.flatMap(({ groups }) => groups), ids = (own) => groups(own).map(({ events }) => events.map(({ id }) => id));
const plain = (id, title) => `“${title ?? `#${id}`}”`, say = (each) => String(describe({ kind: "note", ...each }, plain));

test("only what clearly belongs together becomes one entry", () => {
  const own = record({ 9: version(change("updated", 5)), 8: version(change("updated", 5)), 7: version(change("created", 3), change("created", 4)), 6: version(change("created", 2)), 5: version(change("created", 1)) });
  const board = { channel: "board", actor: "Du" }, why = { purpose: "Set up", reason: "Asked for" };
  enter([
    event(10, { ...board, version: 9, at: at(15, 5) }), event(9, { ...board, version: 9, at: at(15, 4) }), event(8, { ...board, version: 8, at: at(15) }),
    event(7, { ...why, version: 7, at: at(14) }), event(6, { ...why, version: 6, at: at(13, 50) }), event(5, { version: 5, at: at(13, 40) }),
    event(4, { ...why, changed: false, contentChanged: false, version: 5, at: at(13, 30) }),
  ], own);
  assert.deepEqual(ids(own), [[10, 9, 8], [7, 6], [5], [4]], "a run of saves, the same entry again, the same reason; a read joins no change");
  const [run, two, , read] = groups(own);
  assert.deepEqual([run.changes.length, run.total, two.total, read.total], [2, 2, 3, 0], "a version is told once");
  assert.deepEqual([reasons(two.events), reasons(run.events)], [["Set up – Asked for"], []]);
  const apart = (...events) => { const own = record(); enter(events, own); return ids(own).length; };
  assert.equal(apart(event(3, { at: at(10), purpose: "x" }), event(2, { at: at(8), purpose: "x" })), 2, "an hour later");
  assert.equal(apart(event(3, { purpose: "x" }), event(2, { purpose: "x", actor: "ChatGPT (MCP)" })), 2, "somebody else");
  assert.equal(apart(event(3, { version: 4, contentChanged: false }), event(2, { version: 4 })), 2, "the to-do folders after an edit of the content, in the same version");
  assert.equal(apart(event(3, { purpose: "x", outcomeNote: { text: "Yes" } }), event(2, { purpose: "x" })), 2, "an outcome stands alone");
});

test("the next page goes on with the last entry, and a day ends at midnight", () => {
  const own = record(), why = { purpose: "p", reason: "r" };
  enter([event(20, { ...why, at: at(9) })], own);
  enter([event(19, { ...why, at: at(8, 55) }), event(18, { ...why, at: at(0, 5) }), event(17, { ...why, at: at(23, 58, 20) })], own);
  assert.deepEqual(own.days.map(({ day, groups }) => [day, groups.map(({ events }) => events.length)]), [["2026-12-21", [2, 1]], ["2026-12-20", [1]]]);
  assert.equal(dayKey(new Date(2026, 0, 2, 23, 59)), "2026-01-02");
});

test("a change is one sentence that says no more than was recorded", () => {
  assert.equal(say(change("created", 1, { kind: "finding", title: "Fire of 1893" })), "Finding “Fire of 1893” created");
  assert.equal(say(change("moved", 1, { detail: { parent: { from: null, to: 7 } } })), "“N1” moved to “#7”");
  assert.equal(say(change("moved", 1, { detail: { parent: { from: 7, to: null } } })), "“N1” moved to project level");
  assert.equal(say(change("moved", 1)), "“N1” moved");
  assert.equal(say(change("updated", 1, { title: "New", fields: ["title"], detail: { title: { from: "Old <b>", to: "New" } } })), "“Old &lt;b&gt;” renamed to “New”");
  assert.equal(say(change("updated", 1, { kind: "task", fields: ["status"], detail: { status: { from: "open", to: "done" } } })), "“N1” is now done");
  assert.equal(say(change("updated", 1, { fields: ["body"] })), "Note “N1” revised");
  assert.equal(say(change("updated", 1, { fields: ["body", "url", "brand_new"] })), "Note “N1” edited: Text, Address, brand_new");
  assert.equal(say(change("updated", 1, { kind: undefined })), "Entry “N1” edited");
  assert.equal(say(change("unlinked", 1, { detail: { from: 1, to: 2, toTitle: "B", relation: "contradicts" } })), "Link removed: “N1” contradicts “B”");
  assert.equal(say(change("linked", 1, { detail: { to: 2 } })), "Link: “N1” is related to “#2”");
  assert.equal(say({ op: "project-renamed", detail: { from: "A", to: "B" } }), "Project renamed to “B”");
  assert.equal(say({ op: "vision", item: null, fields: ["vision"] }), "Project vision revised");
});

test("a status that was taken away is said in words", () => {
  const gone = change("updated", 1, { kind: "task", fields: ["status"], detail: { status: { from: "open", to: null } } });
  assert.deepEqual([say(gone), fieldLines(gone)], ["Task “N1” edited: Status", ["Status: open → none"]]);
});

test("the details name what was before", () => {
  const detail = { status: { from: "open", to: "done" }, body: { fromLength: 1200, toLength: 1540 }, parent: { from: 7, to: 99 } }, targets = { 7: { title: "Sources" } };
  assert.deepEqual(fieldLines({ op: "updated", kind: "task", detail }, targets), ["Status: open → done", "Location: “Sources” → a topic that no longer exists", "Text: 1,200 → 1,540 characters"]);
  assert.deepEqual(fieldLines({ op: "moved", detail: { parent: { from: null, to: 7 }, position: { from: 1, to: 2 } } }, targets), ["Previously: Project level"]);
  assert.deepEqual(fieldLines({ op: "updated", detail: { title: { from: null, to: "A" }, kind: { from: "note", to: "finding" }, url: {}, fileName: { from: "a.pdf", to: "b.pdf" }, position: {} } }),
    ["Title: “” → “A”", "Kind: Note → Finding", "Address changed", "File: “a.pdf” → “b.pdf”", "Order changed"]);
  assert.deepEqual(fieldLines(change("created", 1)), []);
});

test("many changes are counted", () => {
  const changes = [change("created", 1), change("created", 2), change("linked", 3), change("vision", null)];
  assert.equal(tally({ changes, total: 4 }), "4 changes: 2 created, 1 new link");
  assert.equal(tally({ changes: [...changes, change("linked", 4)], total: 60 }), "60 changes: 2 created, 2 new links (selection)");
  assert.equal(tally({ changes: [change("vision", null)], total: 1 }), "1 change");
});

test("what was read is counted as far as it is known", () => {
  const read = (items, itemCount = items.length) => event(1, { changed: false, items, itemCount }), twelve = Array.from({ length: 12 }, (_, k) => k + 1);
  assert.deepEqual(readBy([read([4]), read([4, 5])]), { ids: [4, 5], cut: false, said: "2 entries affected" });
  assert.deepEqual(readBy([read(twelve, 40)]), { ids: twelve, cut: true, said: "40 entries affected" });
  assert.equal(readBy([read(twelve, 40), read([99])]).said, "At least 40 entries affected");
  assert.equal(readBy([event(1, { changed: false })]).said, false);
});

test("whatever the server records has a name, and what is unknown keeps its own", () => {
  for (const { name } of [...OPERATIONS, ...["board", "legacy_log", "resources/list", "save_mcp_files", "edit_journal", "manage_review"].map((name) => ({ name }))]) assert.notEqual(operationName(name), name);
  assert.equal(operationName("something_new"), "something_new");
  assert.equal(operationName("constructor"), "constructor");
  for (const names of [["edit_journal", "update_project_journal"], ["save_files", "save_chat_files", "save_mcp_files"], ["work_rules", "update_work_rules"]]) {
    assert.equal(new Set(names.map(name => operationName(name))).size, 1);
    assert.deepEqual(names.map(name => operationName(name, true)), names);
  }
  assert.deepEqual([actorName("Du"), actorName("Codex"), stageName("planned"), outcomeName("resolution"), outcomeName("finding")], ["You", "Codex", "planned", "Clarification", "Finding"]);
  for (const kind of KINDS) for (const relation of RELATIONS) assert.doesNotMatch(say(change("linked", 1, { kind, detail: { to: 2, relation } })), /undefined|relates|\{/);
});

/** A project of `count` events behind a feed; `ask` answers only when it is told to. */
function reading(count, size = 3) {
  const own = { count, waiting: [], taken: [], drawn: 0 };
  const answer = (before) => { const all = Array.from({ length: own.count }, (_, k) => ({ id: own.count - k })).filter(({ id }) => !before || id < before), events = all.slice(0, size); return { events, next_before: all.length > size ? events.at(-1).id : null }; };
  own.list = feed((before) => new Promise((resolve, reject) => own.waiting.push({ before, answer: () => resolve(answer(before)), fail: () => reject(new Error("offline")) })), (page, older) => own.taken.push(older), () => { own.drawn++; });
  /** Lets the last question be answered. */
  own.settle = async (how = "answer") => { own.waiting.pop()[how](); await new Promise((next) => setImmediate(next)); };
  own.ids = () => own.list.events?.map(({ id }) => id);
  return own;
}

test("a list keeps its older pages when something new arrives, unless something is missing in between", async () => {
  const own = reading(8), { list } = own;
  list.follow("a");
  await own.settle();
  list.read(true);
  assert.equal(own.waiting[0].before, 6);
  await own.settle();
  assert.deepEqual([own.ids(), list.next], [[8, 7, 6, 5, 4, 3], 3]);
  own.count = 9;
  list.follow("a");
  assert.equal(own.waiting.length, 0, "nothing has changed");
  list.follow("b");
  await own.settle();
  assert.deepEqual([own.ids(), list.next], [[9, 8, 7, 6, 5, 4, 3], 3]);
  own.count = 20;
  list.follow("c");
  await own.settle();
  assert.deepEqual([own.ids(), list.next], [[20, 19, 18], 18], "events 10 to 17 would be missing");
  own.count = 2;
  list.restart();
  assert.equal(own.ids(), undefined);
  await own.settle();
  assert.deepEqual([own.ids(), list.next, own.taken], [[2, 1], null, [false, true, false, false, false]]);
});

test("a failure keeps what is there, and a late answer changes nothing", async () => {
  const own = reading(8), { list } = own;
  list.read();
  await own.settle("fail");
  assert.deepEqual([list.failed, list.events, list.busy], [{ older: false, message: "offline" }, null, null]);
  list.read();
  await own.settle();
  assert.equal(list.failed, null);
  list.read(true);
  await own.settle("fail");
  assert.deepEqual([list.failed, own.ids()], [{ older: true, message: "offline" }, [8, 7, 6]]);
  list.read(true);
  list.read(true);
  assert.equal(own.waiting.length, 1, "one page at a time");
  const [late] = own.waiting.splice(0);
  own.count = 2;
  list.restart();
  late.answer();
  await own.settle();
  assert.deepEqual([own.ids(), list.failed], [[2, 1], null]);
});
test("comparison stays focused past the excerpt, including insertion, removal and joined characters", () => {
  const beginning = "Still the same. ".repeat(6000), end = " and the rest of the text. ".repeat(600);
  for (const [from, to] of [["Twelve", "Fourteen"], ["", "added "], ["old ", ""], ["👩🏽‍💻", "👩🏽‍🔬"], ["À", "Á"]]) {
    const diff = textChange(beginning + from + end, beginning + to + end);
    assert.deepEqual([diff.removed, diff.added], [from, to]);
    assert.ok(diff.leading.startsWith("…") && diff.trailing.endsWith("…"));
    assert.ok(JSON.stringify(diff).length < 400);
  }
  assert.equal(textChange("unchanged", "unchanged"), null);
  const spaced = textChange("Twelve " + beginning + "copper", "Fourteen " + beginning + "iron");
  assert.match(spaced.removed, /^Twelve .*….*copper$/);
  assert.match(spaced.added, /^Fourteen .*….*iron$/);
  assert.ok(spaced.added.length <= 110);
  for (const word of ["Wort", "👩🏽‍💻"]) {
    assert.deepEqual(textChange(word, "Neues " + word), { leading: "", removed: "", added: "Neues ", trailing: word });
    assert.deepEqual(textChange("Neues " + word, word), { leading: "", removed: "Neues ", added: "", trailing: word });
  }
  const old = "a".repeat(9000);
  assert.match(textChange(old + "5", old + "6").added, /6$/);
  for (const value of Object.values(textChange("😀".repeat(600), "🐣".repeat(500)))) assert.ok(value.isWellFormed());
});
test("nearby changes share the unchanged words and keep both texts intact", () => {
  assert.deepEqual(editSpans("red beam on Friday", "blue beam on Monday"),
    [{ removed: "red", added: "blue" }, { shared: " beam on " }, { removed: "Friday", added: "Monday" }]);
  for (const [before, after] of [
    ["12 m, then 3 m, then 8 m", "16 m, then 4 m, then 5 m"],
    ["👩🏿‍💻 am Dienstag", "👩🏿‍🔬 am Mittwoch"],
    ["Lead <strong>this</strong> end", "See <strong>this</strong> today"],
    ["before", "after"], ["", "added"], ["gone", ""],
  ]) {
    const parts = editSpans(before, after);
    assert.ok(parts.length <= 7);
    assert.equal(parts.map(row => row.shared ?? row.removed).join(""), before);
    assert.equal(parts.map(row => row.shared ?? row.added).join(""), after);
  }
});
