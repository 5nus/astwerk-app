// The board's API as a running app answers it. A number in brackets, as in [B3], stands for the defect a test keeps from coming back.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { startInstance } from "../tools/instance.mjs";

let app;
before(async () => { app = await startInstance(fileURLToPath(new URL("..", import.meta.url))); });
after(() => app.stop());
const ok = async (method, url, body) => { const { status, body: answer } = await app.call(method, `/api${url}`, body); assert.equal(status, 200, `${method} ${url}: ${JSON.stringify(answer)}`); return answer; };
const refused = async (status, method, url, body) => { const answer = await app.call(method, `/api${url}`, body); assert.equal(answer.status, status, JSON.stringify(answer.body)); return answer.body; };
const project = async (name) => (await ok("POST", "/projects", { name })).id;
const entry = (id, title, more) => ok("POST", `/projects/${id}/items`, { title, kind: "note", parent: null, ...more });
const revision = async (id) => (await ok("GET", `/projects/${id}/rev`)).rev;

test("repeated board reads respect revisions, other clients and project changes [B118]", async () => {
  const id = await project("Garden"), next = await project("Water"), note = await entry(id, "Rose");
  const read = (suffix = "") => ok("GET", `/projects/${id}${suffix}`), first = await read();
  assert.deepEqual(await read(), first);
  assert.equal((await read(`?items_at=${first.project.rev}`)).items, null);
  assert.deepEqual(await read(), first);
  await ok("PATCH", `/items/${note.id}`, { title: "Lily", previous: { title: "Rose" } });
  const edited = await read(`?items_at=${first.project.rev}`);
  assert.equal(edited.items[0].title, "Lily");
  assert.deepEqual(await read(), edited);
  // A second connection can update a stored field without bumping the revision.
  const other = new DatabaseSync(path.join(app.dir, "astwerk.db"));
  try { other.prepare("UPDATE items SET title = ? WHERE id = ?").run("Iris", note.id); }
  finally { other.close(); }
  const latest = await read();
  assert.equal(latest.project.rev, edited.project.rev);
  assert.equal(latest.items[0].title, "Iris");
  assert.deepEqual((await ok("GET", `/projects/${next}`)).items, []);
  assert.deepEqual(await read(), latest);
});

test("the board shows what an AI app of the version before stores as what it is now", async () => {
  const id = await project("Pond"), older = new DatabaseSync(path.join(app.dir, "astwerk.db"));
  try { older.prepare("INSERT INTO items(project_id, kind, title, body, status, created_at, updated_at) VALUES (?, 'question', 'How deep is it?', '', 'open', '2026-05-01T08:00:00.000Z', '2026-05-01T08:00:00.000Z')").run(id); }
  finally { older.close(); }
  assert.deepEqual((await ok("GET", `/projects/${id}`)).items.map(({ kind, status, title }) => [kind, status, title]), [["task", "open", "How deep is it?"]]);
});

test("a body that is no object is refused, not an internal error [B3]", async () => {
  const id = await project("Eingaben");
  for (const body of [null, 5, "x", [], true]) await refused(400, "POST", `/projects/${id}/items`, body);
  for (const links of [5, true, {}, [null], "x"]) await refused(400, "POST", `/projects/${id}/items`, { title: "x", links });
  assert.equal((await ok("GET", `/projects/${id}`)).items.length, 0);
});

test("an import whose entry is its own parent names the reason [B4]", async () => {
  const answer = await refused(400, "POST", "/import", { format: "astwerk", version: 1, project: { name: "Schleife" }, links: [], items: [{ id: 1, title: "a", parent: 1 }] });
  assert.equal(answer.error, "Export enthält eine zirkuläre Struktur");
  assert.equal(answer.code, "INVALID_INPUT");
  assert.equal((await ok("GET", "/projects")).some(({ name }) => name === "Schleife"), false);
});

test("a connection that exists already changes nothing [B5]", async () => {
  const id = await project("Verbindungen"), from = (await entry(id, "a")).id, to = (await entry(id, "b")).id;
  const first = await ok("POST", "/links", { from, to, relation: "supports" }), before = await revision(id);
  assert.deepEqual(await ok("POST", "/links", { from, to, relation: "supports" }), first);
  assert.equal(await revision(id), before);
});

test("a missing or impossible number of an entry is a wrong input, not a missing entry [B10]", async () => {
  const id = await project("Nummern");
  for (const body of [{}, { from: null, to: 1 }, { from: "x", to: 1 }, { from: [], to: 1 }]) assert.doesNotMatch((await refused(400, "POST", "/links", body)).error, /undefined|null/);
  await refused(400, "PUT", `/projects/${id}/learning/read`, {});
});

test("HEAD answers like GET without a body, also for the start page and a missing address [B6]", async () => {
  const [head, get] = await Promise.all(["HEAD", "GET"].map((method) => fetch(app.base, { method })));
  assert.deepEqual([head.status, head.headers.get("etag"), await head.text()], [200, get.headers.get("etag"), ""]);
  const response = await fetch(`${app.base}/gibt-es-nicht`, { method: "HEAD" });
  assert.equal(response.status, 404);
  await ok("GET", "/projects");
});

test("an edit on an old text is refused and names the current revision", async () => {
  const id = await project("Konflikt"), note = await entry(id, "Notiz", { body: "eins" });
  await ok("PATCH", `/items/${note.id}`, { body: "zwei", previous: { body: "eins" } });
  const answer = await refused(409, "PATCH", `/items/${note.id}`, { body: "drei", previous: { body: "eins" } });
  assert.equal(answer.code, "REVISION_CONFLICT");
  assert.equal(answer.details.current_revision, 2);
});

test("moving several entries is one step that can be taken back", async () => {
  const id = await project("Verschieben"), topic = await entry(id, "Thema", { kind: "topic" }), notes = [await entry(id, "a"), await entry(id, "b")].map((note) => note.id);
  const moved = await ok("PUT", `/projects/${id}/place`, { expected_revision: await revision(id), parent: topic.id, ids: notes });
  const parents = async () => (await ok("GET", `/projects/${id}`)).items.filter((item) => notes.includes(item.id)).map(({ parent }) => parent);
  assert.deepEqual(await parents(), [topic.id, topic.id]);
  await ok("POST", `/projects/${id}/undo`, { undo_token: moved.undo_token });
  assert.deepEqual(await parents(), [null, null]);
});

test("merging lets references in other projects follow, and undo brings all back", async () => {
  const one = await project("Eins"), two = await project("Zwei"), source = await entry(one, "Quelle"), target = await entry(one, "Ziel"), other = await entry(two, "Verweis", { body: `[[#${source.id}]]` });
  const bodyOf = async () => (await ok("GET", `/projects/${two}`)).items.find(({ id }) => id === other.id).body, request = { source: source.id, target: target.id, expected_revision: await revision(one) };
  const { references } = await ok("POST", `/projects/${one}/merge`, { ...request, preview: true });
  assert.deepEqual(references.map(({ project: id, count }) => [id, count]), [[two, 1]]);
  const merged = await ok("POST", `/projects/${one}/merge`, { ...request, references });
  assert.equal(await bodyOf(), `[[#${target.id}]]`);
  await refused(409, "POST", `/projects/${one}/undo`, { undo_token: merged.undo_token });
  await ok("POST", `/projects/${one}/undo`, { undo_token: merged.undo_token, related: merged.related });
  assert.equal(await bodyOf(), `[[#${source.id}]]`);
});

test("two linked entries become one when merged, with nothing left over", async () => {
  const id = await project("Zusammen"), link = (from, to) => ok("POST", "/links", { from, to, relation: "relates" });
  const [source, target, third] = [await entry(id, "Regenrinne", { body: "Sie fehlt." }), await entry(id, "Rinne am Hof", { body: "Sie ist weg." }), await entry(id, "Putz")];
  await link(source.id, target.id);
  await link(third.id, source.id);
  await ok("POST", `/projects/${id}/merge`, { source: source.id, target: target.id, expected_revision: await revision(id) });
  const { items, links } = await ok("GET", `/projects/${id}`);
  assert.deepEqual([items.map((item) => item.id).sort(), links.map(({ from, to }) => [from, to])], [[target.id, third.id].sort(), [[third.id, target.id]]]);
  // Two addresses do not fit into one entry. What is left over stays below it and is linked with it as before.
  const [one, other] = [await entry(id, "Seite", { kind: "source", url: "https://example.org/a" }), await entry(id, "Seite", { kind: "source", url: "https://example.org/b" })];
  await link(one.id, other.id);
  await ok("POST", `/projects/${id}/merge`, { source: one.id, target: other.id, expected_revision: await revision(id) });
  const after = await ok("GET", `/projects/${id}`), kept = after.items.find(({ parent }) => parent === other.id);
  assert.equal(kept.url, "https://example.org/a");
  assert.ok(after.links.some(({ from, to }) => from === kept.id && to === other.id));
});

test("search finds a change at once", async () => {
  const id = await project("Suche"), note = await entry(id, "Wärmepumpe"), titles = async (query) => (await ok("GET", `/projects/${id}/search?q=${encodeURIComponent(query)}`)).results.map(({ item }) => item.title);
  assert.deepEqual(await titles("wärmepumpen"), ["Wärmepumpe"]);
  await ok("PATCH", `/items/${note.id}`, { title: "Speicher", previous: { title: "Wärmepumpe" } });
  assert.deepEqual([await titles("wärmepumpe"), await titles("speicher")], [[], ["Speicher"]]);
  await ok("DELETE", `/items/${note.id}?expected_revision=${await revision(id)}`);
  assert.deepEqual(await titles("speicher"), []);
});

test("E8: search exposes a working continuation and refuses ambiguous offsets", async () => {
  const id = await project("Search page"), url = `/projects/${id}/search?limit=1`;
  const a = await entry(id, "First"), b = await entry(id, "Second");
  const first = await ok("GET", url);
  assert.equal(first.results[0].item.id, a.id);
  assert.equal(first.next_offset, 1);
  const next = await ok("GET", url + "&offset=" + first.next_offset);
  assert.equal(next.results[0].item.id, b.id);
  assert.equal(next.next_offset, undefined);
  const continuation = url + "&offset=1&expected_revision=" + first.revision;
  assert.equal(first.revision, await revision(id));
  assert.deepEqual(await ok("GET", continuation), next);
  await entry(id, "Third");
  assert.equal((await refused(409, "GET", continuation)).code, "REVISION_CONFLICT");
  await refused(400, "GET", continuation + "&expected_revision=1");
  for (const bad of ["-1", "1.5", "1&offset=0", "0x1"]) {
    const error = await refused(400, "GET", url + "&offset=" + bad);
    assert.match(error.error, /Position/);
  }
  for (const key of ["within", "exclude"]) {
    const error = await refused(400, "GET", url + "&" + key + "=0x" + a.id.toString(16));
    assert.match(error.error, /ID/);
  }
});

test("a project survives export and import with its file", async () => {
  const id = await project("Umzug");
  await fetch(`${app.base}/api/projects/${id}/files?name=werte.csv&parent=root`, { method: "POST", headers: { "Content-Type": "text/csv" }, body: "a;b\n1;2\n" });
  const copy = await ok("POST", "/import", await ok("GET", `/projects/${id}/export`)), [file] = (await ok("GET", `/projects/${copy.id}`)).items;
  assert.equal((await ok("GET", `/items/${file.id}/source`)).text, "a;b\n1;2\n");
});

test("another website or host name reaches nothing", async () => {
  const { port } = new URL(app.base);
  const status = (headers) => new Promise((resolve, reject) => http.get({ host: "127.0.0.1", port, path: "/api/projects", headers }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject));
  assert.equal(await status({ host: `127.0.0.1:${port}` }), 200);
  assert.equal(await status({ host: "evil.example" }), 403);
  assert.equal(await status({ host: `127.0.0.1:${port}`, origin: "https://evil.example" }), 403);
});

test("L01/X01: unsafe path IDs, coerced references and non-decimal revisions cannot address a different record", async () => {
  const { id } = await ok("POST", "/projects", { name: "Number safety" });
  const a = await ok("POST", "/projects/" + id + "/items", { title: "Parent", kind: "topic" });
  const b = await ok("POST", "/projects/" + id + "/items", { title: "Child", kind: "note" });
  const before = await ok("GET", "/projects/" + id);
  for (const bad of [a.id + "e0", "0x" + a.id.toString(16), a.id + ".000000000000000001"]) {
    const body = await refused(400, "POST", "/links", { from: bad, to: b.id });
    assert.equal(body.code, "INVALID_INPUT");
    assert.equal(body.action, "correct_input");
    await refused(400, "POST", "/projects/" + id + "/items", { title: "misplaced", parent: bad });
  }
  for (const key of ["9007199254740992", "9".repeat(400)]) {
    for (const route of ["/projects/" + key, "/templates/" + key, "/items/" + key + "/source", "/projects/" + id + "/history/" + key])
      assert.equal((await refused(400, "GET", route)).code, "INVALID_INPUT");
  }
  assert.deepEqual(await ok("GET", "/projects/" + id), before);
});

test("P01/X01: a non-decimal revision cannot authorize purging a project", async () => {
  const id = await project("Revision safety");
  await entry(id, "Stay in trash");
  const { rev } = await ok("POST", "/projects/" + id + "/trash", { expected_revision: await revision(id) });
  for (const bad of [rev + "e0", "0x" + rev.toString(16), rev + ".000000000000000001"]) {
    const body = await refused(409, "DELETE", "/projects/" + id + "?expected_revision=" + bad);
    assert.equal(body.code, "REVISION_CONFLICT");
  }
  await ok("POST", "/projects/" + id + "/restore", { expected_revision: rev });
  assert.equal((await ok("GET", "/projects/" + id)).items[0].title, "Stay in trash");
});

test("K01/P01: contradictory revision or owner parameters cannot delete an entry or its link", async () => {
  const id = await project("Ambiguous query");
  const a = await entry(id, "Entry A"), b = await entry(id, "Entry B");
  const link = await ok("POST", "/links", { from: a.id, to: b.id });
  const rev = await revision(id), mixed = "expected_revision=" + rev + "&expected_revision=" + (rev - 1);
  await refused(409, "DELETE", "/items/" + a.id + "?" + mixed);
  await refused(409, "DELETE", "/links/" + link.id + "?project=" + id + "&" + mixed);
  await refused(404, "DELETE", "/links/" + link.id + "?project=" + id + "&project=" + (id + 1) + "&expected_revision=" + rev);
  assert.equal(await revision(id), rev);
  await ok("DELETE", "/links/" + link.id + "?project=" + id + "&expected_revision=" + rev);
});

test("L01/U03: ambiguous upload targets and retry keys create no attachment", async () => {
  const id = await project("Upload target");
  const a = await entry(id, "A"), b = await entry(id, "B");
  const rev = await revision(id);
  for (const query of ["parent=" + a.id + "&parent=" + b.id, "parent=root&request_id=x&request_id=y", "parent=root&name=two.txt"]) {
    const response = await fetch(app.base + "/api/projects/" + id + "/files?name=one.txt&" + query, {
      method: "POST", headers: { "Content-Type": "text/plain" }, body: "Cannot place"
    });
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).code, "INVALID_INPUT");
    assert.equal(await revision(id), rev);
  }
});

test("K01/P01: task assignment and filing are a single guarded change, without unrelated links or partial tasks", async () => {
  const id = await project("Assignment"), away = await project("Away"), url = "/projects/" + id;
  const topic = title => entry(id, title, { kind: "topic" });
  const a = await topic("A"), b = await topic("B"), c = await topic("C"), note = await entry(id, "Also linked");
  const task = await entry(id, "Original", { kind: "task", parent: a.id }), foreign = await entry(away, "Foreign", { kind: "topic" });
  for (const [from, to, relation] of [[b.id, task.id, "relates"], [task.id, note.id, "relates"], [task.id, c.id, "supports"]])
    await ok("POST", "/links", { from, to, relation });
  const read = () => ok("GET", url), change = (operations, rev) => ({ operations, expected_revision: rev });
  const assign = (id, topics, add_only = false) => ({ op: "assign_task", id, topics, add_only });
  const before = await read(), rev = before.project.rev;
  const swap = change([assign(task.id, [c.id])], rev);
  const saved = await ok("PUT", url + "/todos", swap);
  const after = await read();
  assert.equal(after.items.find(i => i.id === task.id).parent, null);
  assert.deepEqual(after.links.map(({ from, to, relation }) => [from, to, relation]), [
    [task.id, note.id, "relates"], [task.id, c.id, "supports"], [task.id, c.id, "relates"],
  ]);
  assert.equal(saved.revision, after.project.rev);
  await refused(409, "PUT", url + "/todos", swap);
  await ok("POST", url + "/undo", { undo_token: saved.undo_token });
  const restored = await read();
  assert.equal(restored.items.find(i => i.id === task.id).parent, a.id);
  assert.deepEqual(restored.links, before.links);
  const create = [{ op: "create", ref: "@new", parent: null, fields: { kind: "task", title: "My task" } }, { op: "file_task", id: "@new", folders: [] }];
  for (const [status, op] of [[404, assign("@new", [a.id, foreign.id])], [400, assign("@new", [note.id])], [400, assign(note.id, [])],
    [400, assign(task.id, [a.id, a.id])], [400, assign(task.id, null)], [400, assign(task.id, [], "yes")], [400, assign(task.id, ["1"])]]) {
    await refused(status, "PUT", url + "/todos", change([...create, op], restored.project.rev));
    assert.deepEqual((await read()).items, restored.items);
    assert.equal(await revision(id), restored.project.rev);
  }
  const once = { ...change([...create, assign("@new", [c.id], true)], restored.project.rev), request_id: "one-task-with-one-topic" };
  const made = await ok("PUT", url + "/todos", once);
  assert.deepEqual(await ok("PUT", url + "/todos", once), made);
  const again = await read();
  assert.equal(again.items.filter(i => i.title === "My task").length, 1);
  assert.equal(again.links.filter(link => link.from === made.refs["@new"] && link.to === c.id).length, 1);
});

test("M06/R05: an over-nested request is refused before receipt creation and a valid retry still works", async () => {
  const id = await project("Depth"), url = "/projects/" + id + "/items", request_id = "over-nested-receipt";
  const raw = '{"title":"First","request_id":"' + request_id + '","extra":' + "[".repeat(8000) + "0" + "]".repeat(8000) + "}";
  const reply = await app.call("POST", "/api" + url, raw, { raw: true });
  assert.equal(reply.status, 400);
  assert.equal(reply.body.code, "INVALID_INPUT");
  assert.deepEqual((await ok("GET", "/projects/" + id)).items, []);
  const data = { title: "Retry", request_id, body: "[{".repeat(8000) + "文字" };
  assert.deepEqual(await ok("POST", url, data), await ok("POST", url, data));
});

test("R05/X11: rejected folder operations preserve the previous project and workspace layout", async () => {
  const id = await project("Folders"), url = "/projects/" + id, layout = "/workspace/layout";
  const task = await entry(id, "Task", { kind: "task" });
  const put = operations => ({ expected_revision: before.project.rev, operations });
  const folder = { op: "create_folder", folder: "my-id", name: "Good", container: null }, before = await ok("GET", url);
  for (const fields of [{ name: "bad\0name" }, { name: "\ud800" }, { name: "a".repeat(501) }, { name: 7 }, { folder: [] },
    { folder: "bad\0id" }, { position: "0" }, { position: -1 }, { container: undefined }]) {
    const bad = { ...folder, ...fields };
    await refused(400, "PUT", url + "/todos", put([bad]));
    assert.deepEqual((await ok("GET", url)).todos, before.todos);
  }
  for (const folders of [undefined, null, {}, [5], "a", ["my-id", "my-id"]]) {
    await refused(400, "PUT", url + "/todos", put([folder, { op: "file_task", id: task.id, folders }]));
    assert.deepEqual((await ok("GET", url)).todos, before.todos);
    assert.equal(await revision(id), before.project.rev);
  }
  const saved = await ok("GET", layout);
  const local = { key: "f-ok", name: "Mine", color: "blue", open: true, children: ["p-" + id] };
  const draft = fields => ({ expected_revision: saved.revision, root: [local.key], folders: [{ ...local, ...fields }] });
  for (const fields of [{ name: "before\0after" }, { name: "\ud800" }, { key: { toString: "x" } }, { color: ["blue"] }, { color: { toString: "" } }, { open: "false" }]) {
    await refused(400, "PUT", layout, draft(fields));
    assert.deepEqual(await ok("GET", layout), saved);
  }
  await ok("PUT", layout, draft({}));
  await ok("PUT", url + "/todos", put([folder, { op: "file_task", id: task.id, folders: [folder.folder] }]));
  assert.deepEqual((await ok("GET", url)).todos.assignments[task.id], [folder.folder]);
});

test("U03/X01: a confirmation returns the existing entry without advertising a superseded filing", async () => {
  const id = await project("Changed filing");
  const topic = await entry(id, "Orchids", { kind: "topic" });
  const url = "/projects/" + id + "/items", fields = { title: "Orchids", parent: "auto", request_id: "filing-attempt" };
  const made = await ok("POST", url, fields);
  assert.equal(made.placedUnder.id, topic.id);
  await ok("PUT", "/projects/" + id + "/place", { ids: [made.id], parent: null, expected_revision: await revision(id) });
  const confirmed = await ok("POST", url + "/confirmation", fields);
  assert.equal(confirmed.id, made.id);
  assert.equal(confirmed.parent, null);
  assert.equal(confirmed.placedUnder, null);
});

test("P01/U05/U03: including a reference requires the shown source and destination and writes once", async () => {
  const from = await project("Source"), to = await project("Other"), foreign = await project("Another");
  const source = await entry(from, "Current"), other = await entry(foreign, "Topic", { kind: "topic" });
  const url = "/projects/" + to + "/include";
  const request = { source: source.id, source_project: from, source_revision: source.item_revision, expected_revision: await revision(to), parent: null, request_id: "include-once" };
  for (const [status, patch] of [[409, { source_revision: 0 }], [409, { source_project: foreign }], [409, { expected_revision: 0 }], [400, { source: [source.id] }], [400, { parent: other.id }], [400, { expected_revision: null }]])
    await refused(status, "POST", url, { ...request, ...patch });
  assert.equal((await ok("GET", "/projects/" + to)).items.length, 0);
  const added = await ok("POST", url, request);
  assert.equal(added.body, "![[#" + source.id + "]]");
  assert.equal(added.title, source.title);
  assert.equal((await ok("POST", url, request)).id, added.id);
  assert.equal((await ok("GET", "/projects/" + to)).items.length, 1);
});

test("retired templates cannot silently create empty entries or projects", async () => {
  const id = await project("Older client");
  const before = await ok("GET", "/projects");
  await refused(400, "POST", "/projects", { name: "Copy", templateId: 12 });
  await refused(400, "POST", "/projects", { name: "Basic", template: true });
  await refused(400, "POST", `/projects/${id}/items`, { kind: "document", title: "Minutes", templateId: 12 });
  await refused(404, "POST", "/templates", { kind: "project", project: id, name: "Copy" });
  assert.deepEqual(await ok("GET", "/projects"), before);
  assert.deepEqual(await ok("GET", "/templates"), []);
});
