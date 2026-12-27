// How finished files get their name on drives and systems that refuse the usual way.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { allow, grantOf } from "../src/server/connections.mjs";
import { place, rename } from "../src/server/rename.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-rename-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const refusal = (code) => Object.assign(new Error(code), { code });

test("Windows: a file that somebody still reads is replaced a moment later, a lasting refusal is reported", (t) => {
  const root = temp(t), [from, to] = ["new", "old"].map((name) => path.join(root, name)), original = fs.renameSync;
  let refused = 0, times = 3, code = "EPERM";
  t.mock.method(fs, "renameSync", (...args) => { if (refused < times) { refused++; throw refusal(code); } return original(...args); });
  for (const name of [from, to]) fs.writeFileSync(name, name);
  rename(from, to, { platform: "win32" });
  assert.deepEqual([refused, fs.readFileSync(to, "utf8"), fs.existsSync(from)], [3, from, false]);
  [refused, times] = [0, Infinity];
  const began = performance.now();
  assert.throws(() => rename(to, from, { platform: "win32" }), { code: "EPERM" });
  assert.ok(performance.now() - began < 5000 && refused > 5);
  for (const [platform, problem] of [["linux", "EPERM"], ["darwin", "EBUSY"], ["win32", "ENOENT"], ["win32", "ENOSPC"]]) {
    [refused, code] = [0, problem];
    assert.throws(() => rename(to, from, { platform }), { code: problem });
    assert.equal(refused, 1, `${platform} ${problem}`);
  }
});

test("Windows: what another program saves while it has the file open is not overwritten by the next attempt", (t) => {
  const root = temp(t), [from, to, fresh] = ["new", "old", "fresh"].map((name) => path.join(root, name)), original = fs.renameSync;
  let busy;
  t.mock.method(fs, "renameSync", (source, target) => { if (busy) { busy = false; fs.writeFileSync(target, "theirs"); throw refusal("EPERM"); } return original(source, target); });
  for (const name of [from, to]) fs.writeFileSync(name, "known");
  busy = true;
  assert.throws(() => rename(from, to, { platform: "win32", ready: () => { if (fs.readFileSync(to, "utf8") !== "known") throw refusal("changed"); } }), { code: "changed" });
  busy = true;
  assert.throws(() => place(from, fresh, { platform: "win32" }), { code: "EEXIST" });
  assert.deepEqual([from, to, fresh].map((name) => fs.readFileSync(name, "utf8")), ["known", "theirs", "theirs"]);
});

test("a drive that knows only one name for a file takes new files too, but never in the place of another one", (t) => {
  const root = temp(t), [first, second, target] = ["first", "second", "target"].map((name) => path.join(root, name));
  const mock = t.mock.method(fs, "linkSync", () => { throw refusal("EPERM"); });
  for (const name of [first, second]) fs.writeFileSync(name, name);
  place(first, target);
  assert.throws(() => place(second, target), { code: "EEXIST" });
  assert.deepEqual([first, second, target].map((name) => fs.existsSync(name) && fs.readFileSync(name, "utf8")), [false, second, first]);
  mock.mock.mockImplementation(() => { throw refusal("ENOSPC"); });
  assert.throws(() => place(second, path.join(root, "other"), { platform: "linux" }), { code: "ENOSPC" });
  mock.mock.mockImplementation(() => assert.fail("Windows does not always let go of a file with two names"));
  assert.throws(() => place(second, target, { platform: "win32" }), { code: "EEXIST" });
  assert.throws(() => place(path.join(root, "missing"), path.join(root, "other"), { platform: "win32" }), { code: "ENOENT" });
  assert.ok(!fs.existsSync(path.join(root, "other")), "no empty file stays behind");
  place(second, path.join(root, "other"), { platform: "win32" });
  assert.equal(fs.readFileSync(path.join(root, "other"), "utf8"), second);
  // The permissions of the AI apps lie on the same drive.
  mock.mock.mockImplementation(() => { throw refusal("ENOTSUP"); });
  const db = openWorkspace(path.join(root, "data"));
  t.after(() => db.close());
  for (const write of [true, false]) {
    allow(db, "cursor", { write, history: false, projects: null });
    assert.equal(grantOf(db, "cursor")().writes, write);
  }
  assert.deepEqual(fs.readdirSync(path.join(root, "data", "verbindungen")), ["cursor.json"]);
});
