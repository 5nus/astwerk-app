// Project-specific assistant work: margin notes, filing, description drafts and verification against the current vision.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { aiPrograms, note } from "./ai-program.mjs";
import { assistant, only, ROOT, until } from "./assistant-fixture.mjs";

test("Notes can be moved, put away, brought back and turned into entries", only, async (t) => {
  const { ok, refused, project, allow, look, map, programs } = await assistant(t), { id } = await project("Ausleihe", { title: "Eintrag 0" }), other = await project("Anderes", { title: "Eintrag" });
  await allow([id]);
  const texts = ["Erster Gedanke zur Rückgabe. Ein Automat könnte sonntags reichen, wenn er gewartet wird.", "Lesesaal zuerst öffnen?", "Spenden decken nur Januar.", "Barrierefreier Eingang fehlt noch völlig."];
  for (const [at, text] of texts.entries()) { programs.set({ answers: [note(text)] }); await look(id); await ok("POST", `/projects/${id}/items`, { title: `Eintrag ${at + 1}`, kind: "note", parent: null }); }
  const { annotations: [fourth, third, second] } = await map(id), hidden = async () => (await ok("GET", "/assistant")).analyses[0].hiddenNotes, act = (note, body, where = id) => ok("PATCH", `/assistant/${where}/${note}`, body);
  assert.deepEqual([(await map(id)).annotations.length, (await hidden()).map(({ text }) => text)], [3, [texts[0]]], "three at most, the oldest goes");
  await act(fourth.id, { action: "move", x: 120.5, y: -40 });
  assert.deepEqual((({ x, y }) => [x, y])((await map(id)).annotations[0]), [120.5, -40]);
  await refused(400, "PATCH", `/assistant/${id}/${fourth.id}`, { action: "move", x: 1 });
  await refused(409, "PATCH", `/assistant/${other.id}/${fourth.id}`, { action: "hide" });

  // One comes back, the oldest visible one makes room.
  const [{ id: first }] = await hidden();
  await refused(404, "POST", `/assistant/${other.id}/restore`, { id: first });
  const back = await ok("POST", `/assistant/${id}/restore`, { id: first });
  assert.deepEqual([back.annotations.map(({ id }) => id), back.hidden], [[fourth.id, third.id, first], [{ id: second.id, text: second.text }]]);
  assert.deepEqual(await hidden(), back.hidden);
  await act(first, { action: "todo" });
  await refused(409, "PATCH", `/assistant/${id}/${first}`, { action: "todo" });
  await act(third.id, { action: "note" });
  await act(fourth.id, { action: "discard" });
  const { items } = await ok("GET", `/projects/${id}`), made = items.filter(({ title }) => !title.startsWith("Eintrag")).map(({ kind, title, body }) => [kind, title, body]);
  assert.deepEqual(made, [["task", "Erster Gedanke zur Rückgabe.", texts[0]], ["note", texts[2], ""]]);
  assert.deepEqual([(await map(id)).annotations, (await hidden()).length], [[], 1]);
  await refused(404, "POST", `/assistant/${id}/restore`, { id: fourth.id });
  // Thrown away is not forgotten, so it is not said again.
  programs.set({ answers: [note(texts[3])] });
  assert.equal((await look(id)).newId, undefined);
});

test("M6/F14: converting a model note to task or note never splits the boundary grapheme", only, async t => {
  const { allow, ok, project, look, programs, dir, app } = await assistant(t);
  const cases = [];
  for (const action of ["todo", "note"]) for (const [prefix, symbol] of [[178, "🌳"], [179, "🌳"], [178, "e\u0301"], [179, "e\u0301"], [178, "👩‍🔬"]]) {
    const { id } = await project("Fall " + cases.length, { title: "Eintrag" });
    const first = "a".repeat(prefix);
    cases.push({ id, action, text: first + symbol + " Inhalt", expected: first + (prefix + symbol.length <= 180 ? symbol : "") });
  }
  await allow(cases.map(row => row.id));
  for (const { id, action, text } of cases) {
    programs.set({ answers: [note(text)] });
    const { newId } = await look(id);
    assert.ok(newId);
    await ok("PATCH", `/assistant/${id}/${newId}`, { action });
  }
  const exit = new Promise(resolve => app.child.once("exit", resolve));
  app.child.kill();
  await exit;
  const copy = new DatabaseSync(path.join(dir, "astwerk.db"), { readOnly: true });
  try {
    for (const { id, action, text, expected } of cases) {
      const row = copy.prepare("SELECT kind, title, body FROM items WHERE project_id = ? ORDER BY id DESC LIMIT 1").get(id);
      assert.deepEqual([row.kind, row.title, row.body], [action === "todo" ? "task" : "note", expected, text]);
    }
  } finally { copy.close(); }
});

test("Filing permissions are local to the board and pick up MCP work saved while it was closed", only, async t => {
  const data = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "astwerk-filing-mcp-"));
  const first = await assistant(t, { data }), programs = aiPrograms(path.join(data, "app-konfiguration"));
  const { id, entries: [topic] } = await first.project("Bibliothek", { kind: "topic", title: "Leseabend" });
  const url = `/assistant/${id}/filing`, pathOf = `/projects/${id}`;
  await first.allow([id]);
  const { generation } = await first.ok("GET", url), expected_revision = (await first.ok("GET", pathOf)).project.rev;
  const grant = { enabled: true, confirmed: true, generation, expected_revision };
  await first.refused(400, "PUT", url, { ...grant, operations: [] });
  await first.refused(403, "PUT", url, { ...grant, confirmed: false });
  await first.refused(409, "PUT", url, { ...grant, expected_revision: expected_revision + 1 });
  assert.equal((await first.ok("PUT", url, grant)).automatic, true);
  await first.app.stop();
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, "bin/astwerk.mjs"), "mcp", "--data", data],
    env: { ...process.env, ASTWERK_ENV: "test" }, stderr: "ignore" }));
  const use = async (name, args) => {
    const { content, isError } = await client.callTool({ name, arguments: { project: id, ...args } });
    assert.ok(!isError, content[0].text);
    return JSON.parse(content[0].text)[0].id;
  };
  const quote = "Bitte noch Lesekarten drucken.";
  try {
    assert.deepEqual((await client.listTools()).tools.filter(tool => tool.name.includes("filing")).map(tool => tool.name), ["suggest_filing"]);
    const todo = await use("add_items", { items: [{ kind: "task", title: "Leseabend ankündigen", parent: null }] });
    const upload = await use("save_files", { parent: null, files: [{ name: "protokoll.txt", text: quote, description: "Auftrag zum Drucken von Lesekarten für den Leseabend." }] });
    assert.equal(programs.calls("question").length, 0);
    programs.set({ answers: [{ say: { groups: [{ topic, add: [{ upload, quote, title: "Lesekarten drucken" }] }] } }, { say: { keep: [1] } }] });
    const next = await assistant(t, { data });
    try {
      const result = await until(async () => (await next.ok("GET", url)).last, "queued upload reviewed");
      assert.deepEqual([result.checked, result.created, result.filed], [1, 1, 1]);
      const { todos, links } = await next.ok("GET", pathOf);
      assert.deepEqual(todos.assignments[todo], todos.assignments[result.newTasks[0]]);
      assert.ok(links.some(link => link.from === upload && link.to === result.newTasks[0] && link.relation === "supports"));
      assert.equal(programs.calls("question").length, 2);
    } finally { await next.app.stop(); }
  } finally { await client.close(); fs.rmSync(data, { recursive: true, force: true }); }
});

test("description drafts require the exact project, approval and readable evidence and do not write", only, async t => {
  const { ok, project, allow, refused, programs, asked, edit } = await assistant(t);
  const body = "Original negatives are stored at the city archive. Copies are available for the exhibition.";
  const { id, entries: [entry, blank] } = await project("Negatives", { kind: "document", title: "Storage", body }, { kind: "document", title: "Unclear" });
  const { entries: [foreign] } = await project("Other", { kind: "document", title: "Private", body: "Never send this." });
  const path = `/assistant/${id}/description`, board = () => ok("GET", "/projects/" + id), before = await board();
  const data = { expected_revision: before.project.rev, item: entry, item_revision: before.items[0].item_revision, generation: 0, confirmed: true };
  await refused(403, "POST", path, data);
  await allow([id]);
  data.generation = (await ok("GET", `/assistant/${id}/filing`)).generation;
  await refused(403, "POST", path, { ...data, confirmed: false });
  await refused(400, "POST", path, { ...data, confirmed: "false" });
  await refused(400, "POST", path, { ...data, item: foreign });
  assert.equal((await ok("POST", path, { ...data, item: blank })).suggestion, null);
  const valid = { description: "Storage of photographic negatives and access to exhibition copies.", quote: "Copies are available for the exhibition." };
  programs.set({ answers: [{ say: { ...valid, quote: "Unsubstantiated statement." } }, { say: valid }] });
  assert.equal((await ok("POST", path, data)).suggestion, null);
  assert.deepEqual((await ok("POST", path, data)).suggestion, valid);
  assert.equal(asked().at(-1).content, body);
  assert.deepEqual(Object.keys(asked().at(-1).policy).sort(), ["vision", "work_rules"]);
  assert.ok(!JSON.stringify(asked()).includes("Never send this"));
  assert.deepEqual((await board()).items, before.items);
  await edit(id, entry, { body: "Different version of the description." });
  await refused(409, "POST", path, data);
});
test("the project assistant needs a comparison for notes, filing and description drafts when there is a vision", only, async t => {
  const { project, change, allow, look, programs, ok, refused } = await assistant(t);
  const quote = "Only copies are on display at the museum.";
  const { id, entries: [topic, task, document] } = await project("Museum", { kind: "topic", title: "Exhibits" },
    { kind: "task", title: "Label all copies" }, { kind: "document", title: "Museum plan", body: quote });
  const vision = "The museum is open to everyone. ".repeat(80) + "Protect the originals.";
  const vision_check = { reference: "Protect the originals.", approach: "I checked the exhibition plans for original works.",
    result: "Only copies will be on display, keeping the originals in storage.", aligned: true };
  await change(id, { vision, confirmed: true }, "PUT", "/context/vision");
  await allow([id]);
  const answers = [note("Separate labels for copies help visitors understand why the originals remain in storage.")];
  programs.set({ answers });
  assert.equal((await look(id)).newId, undefined);
  programs.set({ answers, review: { publish: true, vision_check } });
  assert.ok((await look(id)).newId);
  const { events } = await ok("GET", `/projects/${id}/journal?reads=1`);
  const { vision_key, ...comparison } = events.find(event => event.operation === "assistant_annotation").visionCheck;
  assert.deepEqual(comparison, vision_check);
  assert.match(vision_key, /^[0-9a-f]{64}$/);
  assert.ok(programs.calls("review").at(-1).input.includes(vision_check.reference));
  assert.ok(!programs.calls("review").at(-1).input.includes(vision_key));

  const url = `/assistant/${id}`, { generation } = await ok("GET", url + "/filing");
  const { project: { rev }, items } = await ok("GET", "/projects/" + id);
  const preview = { expected_revision: rev, generation, use_model: true };
  const groups = [{ topic, tasks: [task] }], draft = { description: "The museum exhibits replicas to protect the original works.", quote };
  programs.set({ answers: [{ say: { groups } }, { say: { groups, vision_check } }, { say: draft }, { say: { ...draft, vision_check } }] });
  await refused(502, "POST", url + "/filing/preview", preview);
  assert.equal((await ok("POST", url + "/filing/preview", preview)).rows[0].source, "assistant");
  const request = { expected_revision: rev, generation, item: document, item_revision: items.find(i => i.id === document).item_revision, confirmed: true };
  await refused(502, "POST", url + "/description", request);
  assert.deepEqual((await ok("POST", url + "/description", request)).suggestion, draft);
  assert.deepEqual((await ok("GET", "/projects/" + id)).items, items);
});

test("changing confirmed instructions during analysis discards the old draft before another model call", only, async t => {
  const { project, change, allow, look, programs } = await assistant(t);
  const { id } = await project("Stadtarchiv", { title: "Testausstellung" });
  await allow([id]);
  for (const [section, fields] of [["rules", { body: "Die Adresse nie angeben." }], ["vision", { vision: "Schütze die Originale.", confirmed: true }]]) {
    programs.forget();
    programs.set({ answers: [note("Ein Besuch im Archiv ist am Montag möglich.", [], { wait: 650 })] });
    const running = look(id);
    await until(() => programs.calls("question").length, "the first look");
    await change(id, fields, "PUT", "/context/" + section);
    const { annotations, pending, running: active } = await running;
    assert.deepEqual([annotations.length, pending, active, programs.calls("review").length], [0, true, false, 0]);
  }
});
