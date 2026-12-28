// What Help lets a person pass on about a defect: the kind of error and the
// place in the code, but nothing that a project or this computer's folders hold.
import assert from "node:assert/strict";
import { test } from "node:test";
import { describeProblem, problemLog } from "../src/shared/problems.mjs";

/** An error as it arrives from somewhere else, with the given stack. */
const error = (message, { name = "TypeError", stack = "", ...more } = {}) => Object.assign(new Error(message), { name, stack, ...more });

test("a problem names the kind of error and what the code tried", () => {
  for (const [message, expected] of [
    ["x.map is not a function", "TypeError: x.map is not a function"],
    ["entries is not iterable", "TypeError: entries is not iterable"],
    ["Cannot read properties of null (reading 'title')", "TypeError: Cannot read properties of null (reading 'title')"],
    ["Cannot set properties of undefined (setting 'rev')", "TypeError: Cannot set properties of undefined (setting 'rev')"],
    ["Cannot read properties of undefined", "TypeError: Cannot read properties of undefined"],
  ]) assert.equal(describeProblem(error(message)), expected);
  assert.equal(describeProblem(error("UNIQUE constraint failed: items.id, items.project_id", { name: "Error", code: "ERR_SQLITE_ERROR", errcode: 1555 })), "Error ERR_SQLITE_ERROR 1555: UNIQUE constraint failed: items.id, items.project_id");
  assert.equal(describeProblem(error("database is locked", { name: "Error", errcode: 5 })), "Error 5: database is locked");
  assert.equal(describeProblem("Fenster beendet: crashed (5)"), "Fenster beendet: crashed (5)");
  // Lines of our own keep their beginning and the system's code for the reason.
  assert.equal(describeProblem("Temporäre Inhalte: ENOENT: no such file or directory, open '/home/anna/geheim'"), "Temporäre Inhalte … ENOENT");
  assert.equal(describeProblem("Die tägliche Sicherung ist fehlgeschlagen: Kein Platz auf „Diagnose“"), "Die tägliche Sicherung ist fehlgeschlagen …");
  assert.equal(describeProblem(undefined), "…");
});

test("a message that might quote a project, a folder or an address is not told at all", () => {
  const secret = /Diagnose|geheim|anna|example|Übersicht/i, thrown = (run) => { try { run(); } catch (problem) { return problem; } return assert.fail("nothing was thrown"); };
  // The words of the engine itself, some of them without any quotes.
  for (const run of [
    () => JSON.parse('{"Diagnose": geheim}'), () => Object.fromEntries(["Diagnose geheim"]), () => BigInt("Diagnose geheim"), () => new RegExp("(Diagnose geheim"),
    () => new URL("Diagnose geheim"), () => decodeURIComponent("%Diagnose"), () => undefined["Diagnose"], () => structuredClone(() => "Diagnose geheim"), () => "a".repeat(-1), () => new Intl.DateTimeFormat("Diagnose geheim"),
  ]) {
    const text = describeProblem(thrown(run));
    assert.match(text, /^(?:[A-Z]\w*Error|DataCloneError)(?: [\w ]+)? \(/, text);
    assert.doesNotMatch(text, secret);
  }
  for (const message of ["„Diagnose geheim“ gibt es nicht", "no such column: Diagnose", "Could not open /Übersicht/Diagnose", "Could not open Übersicht/geheim.md", "Could not open C:\\Users\\Anna\\geheim", "\\\\server\\geheim",
    "getaddrinfo ENOTFOUND geheim.example.org", "mail to anna@example.org", "first line\nDiagnose geheim", "Cannot read properties of undefined (reading 'Diagnose')", "UNIQUE constraint failed: Diagnose geheim", "Fenster beendet: Diagnose (5)"]) {
    assert.equal(describeProblem(error(message)), "TypeError");
    assert.doesNotMatch(describeProblem(message), secret);
  }
  assert.equal(describeProblem(error("x", { name: "Diagnose geheim", code: "Diagnose geheim" })), "Error");
});

test("places in the code are given as paths inside of Astwerk, wherever it is installed", () => {
  const stack = (line) => describeProblem(error("x", { stack: `TypeError: x\n    at ${line}` }));
  for (const [line, place] of [
    ["change (file:///tmp/.mount_AstwerkXy/resources/app.asar/src/server/database.mjs:12:3)", "src/server/database.mjs:12:3"],
    ["file:///C:/Users/Anna%20B/AppData/Local/astwerk/app-0.4.0/resources/app.asar/src/desktop/main.mjs:7:1", "src/desktop/main.mjs:7:1"],
    ["read (C:\\Users\\Anna\\astwerk\\resources\\app.asar\\src\\server\\files.mjs:70:9)", "src/server/files.mjs:70:9"],
    ["change (file:///home/anna/Quelltexte/astwerk/src/server/changes.mjs:1:2)", "src/server/changes.mjs:1:2"],
    ["draw (astwerk://app/core/ui.js:80:71)", "core/ui.js:80:71"],
    ["draw (http://127.0.0.1:4317/map/camera.js:5:6)", "map/camera.js:5:6"],
    ["draw@http://localhost:4317/map/camera.js:5:6", "map/camera.js:5:6"],
    ["file:///home/anna/geheim/other.mjs:3:4", "other.mjs:3:4"],
    ["file:///app/test/desktop-window.test.mjs:3:4", "desktop-window.test.mjs:3:4"],
    ["file:///4317/private/other.mjs:3:4", "other.mjs:3:4"],
  ]) assert.equal(stack(line), `TypeError (${place})`);
  assert.equal(stack("node:internal/process/task_queues:105:5"), "TypeError");
  const deep = ["a", "b", "c", "d"].map((name, row) => `    at ${name} (astwerk://app/${name}.js:${row}:1)`).join("\n");
  assert.equal(describeProblem(error("x", { stack: `TypeError: x\n${deep}` })), "TypeError (a.js:0:1 < b.js:1:1 < c.js:2:1)");
});

test("the log counts what repeats itself, keeps only the latest and never fails itself", () => {
  const log = problemLog(3), texts = () => log.list().map(({ text, times }) => [text, times]), missing = (name) => error(`${name} is not defined`, { name: "ReferenceError" }), told = (name) => `ReferenceError: ${name} is not defined`;
  log.note(missing("one"));
  log.note(missing("two"));
  log.note(missing("one"));
  assert.deepEqual(texts(), [[told("two"), 1], [told("one"), 2]]);
  for (const name of ["three", "four"]) log.note(missing(name));
  assert.deepEqual(texts(), [[told("one"), 2], [told("three"), 1], [told("four"), 1]]);
  for (const { at } of log.list()) assert.ok(Math.abs(Date.now() - Date.parse(at)) < 60_000);
  log.list()[0].text = "changed";
  assert.equal(log.list()[0].text, told("one"), "a reader cannot change the log");
  const broken = new Error("x");
  Object.defineProperty(broken, "message", { get() { throw new Error("unreadable"); } });
  assert.doesNotThrow(() => { log.note(broken); log.note(Object.create(null)); log.note(Symbol("x")); });
  assert.equal(log.list().length, 3);
});
