import assert from "node:assert/strict";
import test from "node:test";
import { taskFolders, taskTopics } from "../src/shared/task-topics.mjs";
import { vaultFiles } from "../src/server/vault.mjs";

const items = [
  { id: 1, title: "Obst", kind: "topic", parent: null },
  { id: 2, title: "Äpfel", kind: "topic", parent: 1 },
  { id: 3, title: "Ernte", kind: "note", parent: 2 },
  { id: 4, title: "Pflücken", kind: "task", parent: 3 },
  { id: 5, title: "Einkauf", kind: "topic", parent: null },
  { id: 6, title: "Bezahlen", kind: "task", parent: 5 },
  { id: 7, title: "Anrufen", kind: "task", parent: null },
  { id: 8, title: "Wiegen", kind: "task", parent: null, status: "done" },
].map(entry => ({ body: "", ...entry }));
const tasks = items.filter(item => item.kind === "task");
const links = [{ from: 2, to: 8, relation: "relates" }, { from: 8, to: 1, relation: "relates" }];
const todos = { folders: [{ id: "own", name: "Kasse", parent: null }], assignments: { 6: ["own"], 7: [] } };

test("only unfiled tasks add topic paths and a scoped view starts inside its topic", () => {
  const assigned = taskTopics(items, links);
  const all = taskFolders(tasks, items, null, assigned, todos, "Thema");
  assert.deepEqual(all.folders.map(({ name, parent }) => [name, parent]), [["Kasse", null], ["Obst", null], ["Äpfel", "@topic:1"]]);
  assert.deepEqual(all.of(4), ["@topic:2"], "even a task below a note has a nearest topic");
  assert.deepEqual(all.of(6), ["own"]);
  assert.deepEqual(all.of(7), [null]);
  assert.deepEqual(all.of(8), ["@topic:2", "@topic:1"]);
  const branch = taskFolders(tasks, items.slice(1, 4), 1, assigned, todos, "Thema");
  assert.deepEqual(branch.list.map(task => task.id), [4, 8]);
  assert.deepEqual(branch.folders.map(folder => folder.parent), [null, null]);
  assert.deepEqual(branch.of(8), ["@topic:2", null]);
});

test("matching titles keep distinct identities and only the displayed topics get a suffix", () => {
  const saved = { id: "own", name: "Obst", parent: null }, custom = { ...todos, folders: [saved] };
  const names = entries => {
    const rows = entries.filter(entry => entry.kind === "task");
    const view = taskFolders(rows, entries, null, taskTopics(entries, links), custom, "Topic");
    return view.folders.filter(folder => folder.parent === null).map(folder => folder.name);
  };
  assert.deepEqual(names(items), ["Obst", "Obst · Topic"]);
  const duplicate = { id: 9, title: "Obst", kind: "topic", parent: null };
  assert.deepEqual(names([...items, duplicate, { id: 10, title: "Sortieren", kind: "task", parent: 9 }]), ["Obst", "Obst · Topic #1", "Obst · Topic #9"]);
  assert.equal(saved.name, "Obst");
});

test("the readable task export uses the same folders without changing the saved assignments", () => {
  const project = { name: "Garten" }, before = structuredClone(todos);
  const files = [...vaultFiles({ project, items, links, todos })];
  const read = name => files.find(file => file.path === "_Astwerk/" + name).bytes.toString();
  const text = read("Aufgaben.md");
  assert.equal(text, [
    "# Aufgaben", "", "- [ ] [[Anrufen]]", "",
    "## Kasse", "", "- [ ] [[Einkauf/Bezahlen]]", "",
    "## Obst", "", "- [x] [[Wiegen]]", "",
    "### Äpfel", "", "- [ ] [[Obst/Äpfel/Ernte/Pflücken]]", "- [x] [[Wiegen]]", "",
  ].join("\n"));
  assert.deepEqual(JSON.parse(read("todos.json")), before);
  assert.deepEqual(todos, before);
});
