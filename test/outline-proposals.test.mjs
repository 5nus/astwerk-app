// An AI application proposes another outline, and the person takes over what
// they agree with: nothing changes before that, single points can be chosen,
// and what somebody has done in the meantime stays as it is.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startInstance } from "../tools/instance.mjs";
import { textsOf } from "./answers.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), TEXT = "Wer länger als eine halbe Stunde fährt, zahlt 1,50 € für jede weitere halbe Stunde.";
let app;
before(async () => { app = await startInstance(ROOT); });
after(() => app.stop());

/** A project with a drawer of four tasks, two topics for the same matter, and one that could be called better. */
async function project(t) {
  const client = new Client({ name: "Gliederer", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", path.join(ROOT, "bin/astwerk.mjs"), "mcp", "--data", app.dir], stderr: "ignore" }));
  t.after(() => client.close());
  const call = async (name, args = {}) => { const { content, isError } = await client.callTool({ name, arguments: args }); return { isError: !!isError, texts: textsOf(content) }; };
  const use = async (name, args) => { const { isError, texts } = await call(name, args); assert.ok(!isError, texts[0]); return JSON.parse(texts[0]); };
  const { id } = await use("create_project", { name: `Räder ${Math.random()}` }), add = async (items) => (await use("add_items", { project: id, items })).map((entry) => entry.id);
  const [bugs, bikes, cycles, town] = await add(["Fehler beheben", "Räder", "Fahrräder", "Stadt"].map((title) => ({ title, kind: "topic", body: `Hierher gehört, was ${title} betrifft.` })));
  const tasks = await add(["Bremse", "Klingel", "Schild", "Bügel"].map((name) => ({ kind: "task", title: `${name} reparieren`, body: TEXT, parent: bugs })));
  const [seat] = await add([{ kind: "note", title: "Sättel sind zu niedrig", body: TEXT, parent: cycles }]);
  const board = async () => (await app.call("GET", `/api/projects/${id}`)).body, revision = async () => (await board()).project.rev;
  const suggest = async (findings, more = {}) => call("suggest_outline", { project: id, expected_revision: await revision(), assessment: "Fehler stehen getrennt von der Sache, um die es geht.", findings, ...more });
  const decide = async (action, more = {}) => {
    const key = action === "accept" && !("preview_key" in more) ? (await decide("preview", { findings: more.findings })).body.preview_key : undefined;
    return app.call("POST", `/api/projects/${id}/outline-proposal`, { action, ...(action !== "preview" && { expected_revision: await revision() }), preview_key: key, ...more });
  };
  const own = async (operations) => use("apply_project_changes", { project: id, expected_revision: await revision(), operations });
  /** Where everything stands, by title. */
  const outline = async () => { const { items } = await board(), title = new Map(items.map((entry) => [entry.id, entry.title])); return Object.fromEntries(items.map((entry) => [entry.title, title.get(entry.parent) ?? null])); };
  const findings = [
    { text: "Zwei Themen meinen dieselben Räder und werden zu einem.", operations: [{ op: "merge", id: cycles, into: bikes }] },
    { text: "Vier Aufgaben stehen nach ihrer Art statt bei der Sache.", operations: [{ op: "create", ref: "@parts", parent: bikes, fields: { title: "Technik", body: "Was am Rad selbst kaputtgehen kann." } }, { op: "move", entries: [{ id: tasks[0], parent: "@parts" }, { id: tasks[1], parent: "@parts" }, { id: tasks[2], parent: town }, { id: tasks[3], parent: town }] },
      { op: "create_folder", folder: "fehler", name: "Fehler beheben", container: null }, { op: "add_to_folder", folder: "fehler", ids: tasks }, { op: "trash", id: bugs }] },
    { text: "Ein Titel sagt nicht, worum es geht.", operations: [{ op: "edit", id: town, fields: { title: "Standorte in der Stadt" } }] },
    { text: "Die Notiz zu den Sätteln gehört zur Technik.", operations: [{ op: "move", entries: [{ id: seat, parent: "@parts" }] }] },
  ];
  return { id, call, use, board, revision, suggest, decide, own, outline, findings, bugs, bikes, cycles, town, tasks, seat };
}
const left = ({ review }) => review.outline.findings.map((finding) => finding.left);

test("a proposal is shown to the person and changes nothing", async (t) => {
  const { suggest, board, call, id, outline, findings, revision } = await project(t), was = await outline(), rev = await revision(), { isError, texts } = await suggest(findings);
  assert.ok(!isError, texts[0]);
  assert.equal(JSON.parse(texts[0]).findings, 4);
  assert.match(texts.find((text) => text.startsWith("So sähe die Gliederung aus, wenn die Person alles übernimmt")), /- \[neu\] Technik · Thema, 3 Einträge — Was am Rad selbst kaputtgehen kann\./);
  assert.ok(texts.some((text) => text.includes("Whoever asks for a better outline wants a clearly better one")), "the skill comes along");
  assert.deepEqual(await outline(), was);
  assert.equal(await revision(), rev + 1);
  const { review, areas } = await board();
  assert.deepEqual([review.outline.actor, review.outline.assessment, review.outline.findings.map(({ text }) => text)], ["Gliederer (MCP)", "Fehler stehen getrennt von der Sache, um die es geht.", findings.map(({ text }) => text)]);
  assert.deepEqual(left({ review }), [1, 5, 1, 1]);
  assert.equal(JSON.stringify(review).includes("operations"), false, "the browser gets what it shows");
  assert.ok(areas.filled.includes("review"));
  // Another application learns that something is waiting.
  const { texts: [checked] } = await call("inspect_project", { project: id, view: "structure_check" }), { texts: [plain] } = await call("inspect_project", { project: id, view: "structure" });
  assert.match(checked, /## Vorschlag zur Gliederung, über den die Person im Kontrollzentrum entscheidet \(von Gliederer \(MCP\)\)\nFehler stehen getrennt.*\n- Zwei Themen meinen dieselben Räder und werden zu einem\. \(noch offen\)/);
  assert.doesNotMatch(plain, /Vorschlag zur Gliederung/);
});

test("the person looks at single points, takes them over and takes that back", async (t) => {
  const { suggest, decide, board, outline, findings, id, bikes, cycles } = await project(t), was = await outline();
  await suggest(findings);
  const { status, body: seen } = await decide("preview", { findings: [0, 2] });
  assert.equal(status, 200);
  assert.deepEqual([seen.items.find((entry) => entry.title === "Sättel sind zu niedrig").parent, seen.items.some((entry) => entry.id === cycles), seen.items.some(({ title }) => title === "Standorte in der Stadt"), seen.steps, seen.created], [bikes, false, true, 2, []]);
  assert.ok(seen.items.filter(({ kind }) => kind !== "topic").every(({ body }) => body === ""), "entries come without their texts");
  assert.deepEqual(await outline(), was, "looking changes nothing");

  assert.equal((await decide("accept", { findings: [0] })).status, 200);
  assert.deepEqual([(await outline())["Sättel sind zu niedrig"], left(await board())], ["Räder", [0, 5, 1, 1]]);
  // The merged topic is gone. What stood there has not been moved by anybody else, so the last point still holds, and brings along the topic it needs.
  const { body: last } = await decide("accept", { findings: [3] }), now = await outline();
  assert.deepEqual([now["Sättel sind zu niedrig"], now.Technik, now["Bremse reparieren"], last.changed, left(await board())], ["Technik", "Räder", "Fehler beheben", [], [0, 4, 1, 0]]);
  assert.equal((await app.call("POST", `/api/projects/${id}/undo`, { undo_token: last.undo_token })).status, 200);
  assert.deepEqual([(await outline())["Sättel sind zu niedrig"], left(await board())], ["Räder", [0, 5, 1, 1]], "it can be taken over again");
  assert.equal((await decide("accept", { findings: [1, 2, 3] })).status, 200);
  assert.deepEqual(await outline(), { Räder: null, "Standorte in der Stadt": null, Technik: "Räder", "Bremse reparieren": "Technik", "Klingel reparieren": "Technik", "Schild reparieren": "Standorte in der Stadt", "Bügel reparieren": "Standorte in der Stadt", "Sättel sind zu niedrig": "Technik" });
  const { todos, review, items } = await board();
  assert.deepEqual([todos.folders.map(({ name }) => name), Object.values(todos.assignments).flat().length, left({ review })], [["Fehler beheben"], 4, [0, 0, 0, 0]]);
  assert.equal(items.find(({ title }) => title === "Technik").review, false, "the person has seen it");
  assert.equal((await decide("accept", { findings: [0] })).status, 409);
});

test("what somebody has done in the meantime stays", async (t) => {
  const { suggest, decide, own, outline, board, findings, tasks, town, bugs, bikes } = await project(t);
  await suggest(findings);
  await own([{ op: "move", entries: [{ id: tasks[0], parent: town }] }, { op: "edit", id: town, fields: { title: "Rathaus" } }, { op: "create", parent: bugs, fields: { kind: "note", title: "Neue Notiz", body: TEXT } }]);
  assert.deepEqual((await board()).review.outline.findings.map(({ left: open, changed, kept }) => [open, changed, kept]), [[1, 0, 0], [4, 1, 1], [0, 1, 0], [1, 0, 0]]);
  const { body } = await decide("accept", { findings: [0, 1, 2, 3] }), now = await outline();
  assert.deepEqual([now["Bremse reparieren"], now["Klingel reparieren"], now.Rathaus, now["Fehler beheben"], now["Neue Notiz"]], ["Rathaus", "Technik", null, null, "Fehler beheben"]);
  assert.deepEqual([body.changed.sort(), body.kept], [[tasks[0], town].sort(), [bugs]]);
  // A place that is gone cannot take anything.
  await suggest([{ text: "Die Klingel gehört zur Stadt.", operations: [{ op: "move", entries: [{ id: tasks[1], parent: town }] }] }]);
  await own([{ op: "move", entries: [{ id: tasks[0], parent: bikes }, { id: tasks[2], parent: bikes }, { id: tasks[3], parent: bikes }] }, { op: "trash", id: town, with_content: true }]);
  assert.deepEqual((await board()).review.outline.findings.map(({ left: open, changed }) => [open, changed]), [[0, 1]]);
});

test("what somebody has written since is never replaced, merged or thrown away", async (t) => {
  const { suggest, decide, own, board, outline, seat, town, bikes, cycles, tasks, id, use, revision } = await project(t), entry = async (wanted) => (await board()).items.find((each) => each.id === wanted);
  const [empty] = (await use("add_items", { project: id, items: [{ title: "Leer", kind: "topic", body: "Hierher gehört, was sonst nirgends steht." }] })).map((each) => each.id), change = (which, fields) => own([{ op: "edit", id: which, fields }]);
  await suggest([
    { text: "Die Stadt braucht eine bessere Beschreibung.", operations: [{ op: "edit", id: town, fields: { body: "Hierher gehört, was an den Straßen steht." } }] },
    { text: "Zwei Themen meinen dieselben Räder.", operations: [{ op: "merge", id: cycles, into: bikes }] },
    { text: "Ein leeres Thema kann weg.", operations: [{ op: "trash", id: empty }] },
    { text: "Die Sättel gehören in die Stadt.", operations: [{ op: "move", entries: [{ id: seat, parent: town }] }] },
    { text: "Die Räder haben mit der Stadt zu tun.", operations: [{ op: "relate", from: bikes, to: town, relation: "relates" }] },
  ]);
  const open = async () => (await board()).review.outline.findings.map(({ left: rest, changed }) => [rest, changed]);
  assert.deepEqual(await open(), [[1, 0], [1, 0], [1, 0], [1, 0], [1, 0]]);
  // Somebody makes a note of the topic and writes something of their own into it, describes another anew, and gives the empty one a sense.
  await change(town, { kind: "note", body: "Persönlicher Text." });
  await change(cycles, { body: "Nur noch die alten Räder aus dem Keller." });
  await change(empty, { body: "Hierher gehört der Verleih im Winter." });
  assert.deepEqual(await open(), [[0, 1], [0, 1], [0, 1], [0, 1], [0, 0]]);
  assert.equal((await decide("accept", { findings: [0, 1, 2, 3, 4] })).status, 409);
  assert.deepEqual([(await entry(town)).body, (await outline())["Fahrräder"], (await outline()).Leer, (await outline())["Sättel sind zu niedrig"]], ["Persönlicher Text.", null, null, "Fahrräder"]);

  // Another folder may carry the name the application chose for its own. The task does not end up there.
  await suggest([{ text: "Eine Aufgabe gehört zur Werkstatt.", operations: [{ op: "create_folder", folder: "q1", name: "Werkstatt", container: null }, { op: "create_folder", folder: "q2", name: "Regal", container: "q1" }, { op: "add_to_folder", folder: "q2", ids: [tasks[0]] }] }]);
  await own([{ op: "create_folder", folder: "q1", name: "Kunden", container: null }]);
  assert.deepEqual(await open(), [[0, 1]]);
  await use("apply_project_changes", { project: id, expected_revision: await revision(), operations: [{ op: "remove_folder", folder: "q1" }] });
  assert.deepEqual(await open(), [[3, 0]]);
  assert.equal((await decide("accept", { findings: [0] })).status, 200);
  assert.deepEqual([(await open())[0], (await board()).todos.folders.map(({ name }) => name)], [[0, 0], ["Werkstatt", "Regal"]]);
});

test("a note about something to do can become that task", async (t) => {
  const { suggest, decide, board, own, seat, town, tasks, id } = await project(t), entry = async () => (await board()).items.find((each) => each.id === seat);
  const findings = [{ text: "Eine Notiz sagt, was zu tun ist.", operations: [{ op: "edit", id: seat, fields: { kind: "task", title: "Sättel höher stellen" } }, { op: "create_folder", folder: "technik", name: "Technik", container: null }, { op: "add_to_folder", folder: "technik", ids: [seat] }] }];
  const refused = async (step) => { const { isError, texts: [message] } = await suggest([{ text: "Etwas stimmt nicht.", operations: [step] }]); assert.ok(isError, message); return message; };
  for (const step of [{ op: "edit", id: seat, fields: { kind: "task", body: "Anders." } }, { op: "edit", id: tasks[0], fields: { kind: "task", title: "Anders" } }, { op: "edit", id: town, fields: { kind: "task" } }]) assert.match(await refused(step), /nur aus einer Notiz eine Aufgabe machen/);
  assert.match(await refused({ op: "edit", id: seat, fields: { kind: "source" } }), /muss "task" sein/);

  const { isError, texts } = await suggest(findings);
  assert.ok(!isError, texts[0]);
  const { review } = await board();
  assert.deepEqual([review.outline.findings[0].left, review.outline.findings[0].effect.tasks, review.outline.findings[0].effect.reworded], [3, 1, 0]);
  const { body: seen } = await decide("preview", { findings: [0] });
  assert.deepEqual(seen.items.filter((each) => each.id === seat).map(({ kind, title }) => [kind, title]), [["task", "Sättel höher stellen"]]);
  assert.equal((await entry()).kind, "note", "looking changes nothing");
  const { body: done } = await decide("accept", { findings: [0] }), now = await entry(), { todos } = await board();
  assert.deepEqual([now.kind, now.status, now.title, now.body, todos.assignments[seat]?.length], ["task", "open", "Sättel höher stellen", TEXT, 1]);
  assert.equal((await app.call("POST", `/api/projects/${id}/undo`, { undo_token: done.undo_token })).status, 200);
  assert.deepEqual([(await entry()).kind, (await entry()).title], ["note", "Sättel sind zu niedrig"]);
  // Somebody has given it another title since.
  await own([{ op: "edit", id: seat, fields: { title: "Sättel" } }]);
  assert.deepEqual((await board()).review.outline.findings.map(({ left: open, changed }) => [open, changed]), [[1, 1]]);
});

test("a proposal is about topics and places, and each entry is in one point only", async (t) => {
  const { suggest, decide, board, findings, bugs, tasks, seat, town, bikes, revision } = await project(t), refused = async (operations, ...more) => { const { isError, texts: [message] } = await suggest([{ text: "Etwas stimmt nicht.", operations }, ...more]); assert.ok(isError, message); return message; };
  assert.match(await refused([{ op: "edit", id: seat, fields: { title: "Anders" } }]), /ist kein Thema/);
  assert.match(await refused([{ op: "trash", id: tasks[0] }]), /ist kein Thema/);
  // Otherwise a task would wait for another one without anybody having decided that.
  assert.match(await refused([{ op: "relate", from: tasks[0], to: tasks[1], relation: "relates" }]), /ist kein Thema/);
  assert.match(await refused([{ op: "relate", from: town, to: bikes, relation: "blocks" }]), /relation muss eines davon sein: relates/);
  assert.match(await refused([{ op: "create", ref: "@note", parent: null, fields: { kind: "note", title: "Notiz", body: TEXT } }]), /muss "topic" sein/);
  assert.match(await refused([{ op: "create", ref: "@bare", parent: null, fields: { title: "Ohne Text" } }]), /fields\.body fehlt/);
  assert.match(await refused([{ op: "rename", name: "Anders" }]), /muss eines davon sein: create, edit, move/);
  const message = await refused([{ op: "trash", id: bugs }]);
  assert.match(message, /^Unter "Fehler beheben" stehen noch 4 Einträge: .*Verschiebe zuerst, was bleiben soll\.$/);
  assert.match(await refused([{ op: "move", entries: [{ id: seat, parent: bikes }] }], { text: "Noch einmal.", operations: [{ op: "move", entries: [{ id: seat, parent: town }] }] }), /kommt in zwei Schritten vor/);
  assert.match(await refused([{ op: "move", entries: [{ id: 999_999, parent: bikes }] }]), /nur innerhalb des Projekts/);
  assert.match(await refused([{ op: "move", entries: [{ id: seat, parent: "@missing" }] }]), /Unbekannter Verweis @missing/);
  assert.match(await refused(Array.from({ length: 60 }, (_, at) => ({ op: "create", ref: `@a${at}`, parent: null, fields: { title: `Thema ${at}`, body: TEXT } })), { text: "Mehr.", operations: Array.from({ length: 60 }, (_, at) => ({ op: "create", ref: `@b${at}`, parent: null, fields: { title: `Bereich ${at}`, body: TEXT } })) }), /Höchstens 100 Schritte/);
  assert.match((await suggest(findings, { expected_revision: 1 })).texts[0], /Projekt geändert/);
  assert.equal((await board()).review?.outline ?? null, null, "nothing refused is kept");
  assert.equal((await decide("preview", { findings: [0] })).status, 409);

  // A new one replaces the old one, and the person can put it away.
  await suggest(findings);
  await suggest(findings.slice(2, 3));
  assert.equal((await board()).review.outline.findings.length, 1);
  assert.equal((await decide("preview", { findings: [1] })).status, 409);
  assert.equal((await decide("preview", { findings: [] })).status, 400);
  assert.equal((await app.call("POST", `/api/projects/${(await board()).project.id}/outline-proposal`, { action: "accept", findings: [0], expected_revision: 1 })).status, 409);
  const rev = await revision();
  assert.equal((await decide("discard")).body.revision, rev + 1);
  assert.equal((await board()).review?.outline ?? null, null);
});

test("only the chosen findings of the current proposal and revision can be confirmed", async t => {
  const { suggest, findings, board, decide, revision, own, id, seat } = await project(t);
  await suggest(findings);
  const { body: shown } = await decide("preview", { findings: [2] }), before = await board();
  assert.deepEqual([shown.generation, shown.project, shown.revision, shown.at, shown.proposal_revision, shown.findings],
    [before.generation, id, before.project.rev, before.review.outline.at, before.review.outline.revision, [2]]);
  assert.match(shown.preview_key, /^[a-f0-9]{64}$/);
  const tryOld = values => decide("accept", { findings: [2], preview_key: shown.preview_key, ...values });
  for (const bad of [{ preview_key: undefined }, { preview_key: "x" }, { findings: [0] }, { findings: [0, 2] }]) assert.equal((await tryOld(bad)).status, 409);
  assert.equal(await revision(), shown.revision);
  await own([{ op: "edit", id: seat, fields: { body: "Neue Höhe" } }]);
  assert.equal((await tryOld({})).status, 409, "a caller cannot reuse an old preview with a fresh project revision");
  const second = (await decide("preview", { findings: [2] })).body;
  await suggest(findings);
  assert.equal((await tryOld({ preview_key: second.preview_key })).status, 409, "a replacement is a different proposal even if it gives the same instructions");
  assert.equal((await decide("accept", { findings: [2] })).status, 200);
});

test("changes to placement, metadata, note text and a merge destination protect the affected entries", async t => {
  const { use, id, suggest, decide, own, board, town, seat, bikes, cycles, tasks, bugs } = await project(t);
  const [extra, url] = (await use("add_items", { project: id, items: ["Platz", "Web"].map(title => ({ title, kind: "topic", body: TEXT })) })).map(item => item.id);
  const result = await suggest([{ text: "Themen und Notizen sortieren.", operations: [
    { op: "trash", id: town }, { op: "trash", id: extra }, { op: "trash", id: url },
    { op: "edit", id: seat, fields: { kind: "task" } }, { op: "merge", id: cycles, into: bikes },
    { op: "move", entries: [{ id: tasks[0], parent: bikes }, { id: tasks[1], parent: bikes }] },
  ] }]);
  assert.ok(!result.isError, result.texts[0]);
  await own([{ op: "edit", id: town, fields: { metadata: [{ name: "Ort", value: "Neue Ortsangabe" }] } },
    { op: "move", entries: [{ id: extra, parent: bikes }] }, { op: "edit", id: url, fields: { url: "https://example.org/stadt" } },
    { op: "edit", id: seat, fields: { body: "Das ist bereits erledigt." } }, { op: "edit", id: bikes, fields: { body: "Anderer Zweck" } },
    { op: "edit", id: tasks[0], fields: { body: "Neue Verantwortung" } }]);
  const { body: seen } = await decide("preview", { findings: [0] });
  assert.equal(seen.steps, 1);
  assert.deepEqual(new Set(seen.changed), new Set([town, extra, url, seat, bikes, tasks[0]]));
  const { status, body } = await decide("accept", { findings: [0], preview_key: seen.preview_key });
  assert.equal(status, 200);
  assert.deepEqual(body.changed, seen.changed);
  const { items } = await board(), entry = wanted => items.find(item => item.id === wanted);
  assert.deepEqual([entry(extra).parent, entry(town).metadata[0].value, entry(url).url, entry(seat).kind, entry(seat).body, entry(cycles).kind],
    [bikes, "Neue Ortsangabe", "https://example.org/stadt", "note", "Das ist bereits erledigt.", "topic"]);
  assert.deepEqual([entry(tasks[0]).parent, entry(tasks[1]).parent], [bugs, bikes]);
});

test("preview includes complete merged and redirected texts, actual links, retained entries and folder assignments", async t => {
  const { suggest, decide, board, own, town, bikes, cycles, tasks, seat } = await project(t);
  const body = "H".repeat(2001) + "📌";
  await own([{ op: "edit", id: bikes, fields: { body, url: "https://example.org/bikes" } },
    { op: "edit", id: cycles, fields: { body: "Plan", url: "https://example.org/cycles" } },
    { op: "edit", id: town, fields: { body: "K".repeat(2345) } },
    { op: "edit", id: seat, fields: { body: "Siehe [[#" + cycles + "]]." } },
    { op: "relate", from: town, to: cycles, relation: "relates" }]);
  const { isError, texts } = await suggest([{ text: "Zusammenführen und ablegen.", operations: [
    { op: "merge", id: cycles, into: bikes }, { op: "create_folder", folder: "a", name: "Räder", container: null },
    { op: "create_folder", folder: "b", name: "Werkstatt", container: "a" }, { op: "add_to_folder", folder: "b", ids: [tasks[1]] },
  ] }]);
  assert.ok(!isError, texts[0]);
  const before = await board(), { body: seen } = await decide("preview", { findings: [0] });
  assert.deepEqual([before.review.outline.findings[0].effect.merged, before.review.outline.findings[0].effect.gone], [1, 0]);
  assert.deepEqual(seen.merges, [{ from: cycles, to: bikes, retained: seen.created[0] }]);
  const entry = id => seen.items.find(item => item.id === id);
  assert.equal(entry(bikes).body, body + "\n\n## Fahrräder\n\nPlan");
  assert.equal(entry(seat).body, "Siehe [[#" + bikes + "]].");
  assert.equal(entry(seen.created[0]).body, "Plan");
  assert.ok(!seen.written.includes(town), "an unrelated long text is not shortened or called a change");
  assert.deepEqual(seen.todos.assignments[tasks[1]], ["b"]);
  assert.deepEqual((await board()).items, before.items);
  assert.equal((await decide("accept", { findings: [0], preview_key: seen.preview_key })).status, 200);
  const now = await board();
  assert.deepEqual(seen.todos, now.todos);
  assert.deepEqual(seen.links, now.links);
  for (const id of seen.written) assert.equal(entry(id).body, now.items.find(item => item.id === id).body);
});

test("a merge cannot silently move or rewrite an entry changed since the proposal", async t => {
  const { suggest, decide, own, board, bikes, cycles, seat, tasks, findings } = await project(t);
  await own([{ op: "edit", id: tasks[0], fields: { body: "Siehe [[#" + cycles + "]]." } }]);
  await suggest([{ text: "Als Aufgabe führen.", operations: [{ op: "edit", id: seat, fields: { kind: "task" } }] }, findings[0], findings[2]]);
  await own([{ op: "edit", id: seat, fields: { body: "Das ist bereits erledigt. Siehe [[#" + cycles + "]]." } },
    { op: "edit", id: tasks[0], fields: { body: "Neue Fassung. Siehe [[#" + cycles + "]]." } },
    { op: "create", parent: cycles, fields: { kind: "note", title: "Neuer Eintrag", body: TEXT } }]);
  const before = await board(), added = before.items.find(entry => entry.title === "Neuer Eintrag").id;
  const { body: trial } = await decide("preview", { findings: [0, 1, 2] });
  assert.deepEqual(new Set(trial.changed), new Set([seat, tasks[0], added]));
  assert.equal(trial.steps, 1);
  assert.deepEqual(trial.merges, []);
  assert.equal((await decide("accept", { findings: [0, 1, 2], preview_key: trial.preview_key })).status, 200);
  const related = ({ items }) => items.filter(item => [bikes, cycles, seat, tasks[0], added].includes(item.id));
  assert.deepEqual(related(await board()), related(before));
});

test("accepting a merge first cannot let an earlier wording overwrite the combined text later", async t => {
  const { suggest, decide, board, bikes, findings } = await project(t);
  const result = await suggest([{ text: "Titel näher beschreiben.", operations: [{ op: "edit", id: bikes, fields: { body: "Zieltext neu." } }] }, findings[0]]);
  assert.ok(!result.isError, result.texts[0]);
  assert.equal((await decide("accept", { findings: [1] })).status, 200);
  const { body } = await decide("preview", { findings: [0] });
  assert.deepEqual([body.changed, body.steps], [[bikes], 0]);
  assert.equal((await decide("accept", { findings: [0] })).status, 409);
  assert.match((await board()).items.find(entry => entry.id === bikes).body, /## Fahrräder/);
});
