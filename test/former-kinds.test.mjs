// Astwerk once sorted entries into findings, questions and decisions and marked
// how certain they were. What was stored or remembered that way stays readable,
// and nothing somebody has written gets lost.
import assert from "node:assert/strict";
import { hash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { importFolder } from "../src/server/archives.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { attach } from "../src/server/capture.mjs";
import { changeProject, undoChange } from "../src/server/changes.mjs";
import { exportProject, importProject } from "../src/server/exchange.mjs";
import { kindNow, settled } from "../src/server/former-kinds.mjs";
import { listChanges, snapshot } from "../src/server/history.mjs";
import { addItem, deleteItem, items, links, restoreItems } from "../src/server/items.mjs";
import { noteFields } from "../src/server/notes.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { createProject } from "../src/server/projects.mjs";
import { addTemporary, keepTemporary } from "../src/server/temporary.mjs";
import { vaultFiles } from "../src/server/vault.mjs";
import { readVault } from "../src/server/vault-import.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { descriptionOf, missingDescription } from "../src/shared/descriptions.mjs";

process.env.ASTWERK_ENV = "test";

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "former-kinds-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const db = openWorkspace(path.join(home, "data"));
  t.after(() => db.close());
  const call = async (name, args) => {
    const operation = OPERATIONS.find((each) => each.name === name), changes = { created: [], updated: [] };
    return { value: await invoke(aiCaller(db, { trash: true, history: true }), operation, args, { actor: "Eine KI", changes }), changes };
  };
  return { db, call, home };
}

/** A school yard, as an earlier version exported it. */
const YARD = [
  [1, null, "topic", "Bäume", {}],
  [2, 1, "decision", "Wir pflanzen Linden", { status: "done", body: "Sie vertragen die Trockenheit im Sommer." }],
  [3, 1, "decision", "Kies oder Rasen unter den Bäumen", { status: "open" }],
  [4, 1, "question", "Wer gießt die Bäume im Sommer?", { status: "open", body: "Der Hausmeister ist drei Wochen lang nicht da." }],
  [5, 1, "question", "Wie tief liegen die Leitungen?", { status: "done", body: "Sie liegen 80 Zentimeter tief." }],
  [6, 1, "finding", "Der Boden ist verdichtet", { certainty: "confirmed" }],
  [7, 1, "finding", "Der Boden ist locker", { certainty: "outdated", successor: 6, body: "So stand es im Plan von 2019." }],
  [8, 1, "finding", "Zwei Kastanien sind krank", { certainty: "uncertain" }],
  [9, 1, "note", "Die Kastanien sind gesund", { body: "Das sagt der Hausmeister." }],
  [10, 1, "task", "Bodenprobe nehmen", { status: "active" }],
];
const yard = (more = {}) => ({ format: "astwerk", version: 1, project: { name: "Schulhof" }, items: YARD.map(([id, parent, kind, title, fields]) => ({ id, parent, kind, title, body: "", ...fields })),
  links: [{ from: 9, to: 8, relation: "contradicts" }, { from: 6, to: 2, relation: "supports" }], ...more });

test("an older export says in its texts what its kinds and marks once said", (t) => {
  const { db } = setup(t), { id } = importProject(db, yard()), all = items(db, id), at = (title) => all.find((entry) => entry.title === title), said = (title) => { const { kind, status, body } = at(title); return [kind, status, body]; };
  assert.deepEqual(said("Wir pflanzen Linden"), ["note", null, "Das ist so entschieden.\n\nSie vertragen die Trockenheit im Sommer."]);
  assert.deepEqual(said("Kies oder Rasen unter den Bäumen"), ["task", "open", "Das ist ein Vorschlag und noch nicht entschieden."]);
  assert.deepEqual(said("Wer gießt die Bäume im Sommer?"), ["task", "open", "Der Hausmeister ist drei Wochen lang nicht da."]);
  assert.deepEqual(said("Wie tief liegen die Leitungen?"), ["note", null, "Sie liegen 80 Zentimeter tief."], "an answer is something known");
  assert.deepEqual(said("Der Boden ist verdichtet"), ["note", null, "Das ist gesichert."]);
  const firm = at("Der Boden ist verdichtet").id, ill = at("Zwei Kastanien sind krank").id;
  assert.deepEqual(said("Der Boden ist locker"), ["note", null, `Das gilt nicht mehr. Stattdessen gilt [[#${firm}]].\n\nSo stand es im Plan von 2019.`]);
  assert.deepEqual(said("Zwei Kastanien sind krank"), ["note", null, "Das ist noch unsicher."]);
  assert.deepEqual(said("Die Kastanien sind gesund"), ["note", null, `Das widerspricht [[#${ill}]].\n\nDas sagt der Hausmeister.`]);
  assert.deepEqual(said("Bodenprobe nehmen"), ["task", "active", ""]);
  const named = (entry) => all.find((each) => each.id === entry).title;
  assert.deepEqual(links(db, id).map(({ from, to, relation }) => [named(from), relation, named(to)]).sort(), [["Der Boden ist locker", "relates", "Der Boden ist verdichtet"], ["Der Boden ist verdichtet", "supports", "Wir pflanzen Linden"], ["Die Kastanien sind gesund", "relates", "Zwei Kastanien sind krank"]]);
  // What is exported now holds nothing of the old way, so it comes back as it is.
  const again = exportProject(db, id);
  assert.doesNotMatch(JSON.stringify([again.items, again.links]), /"(?:certainty|successor|contradicts|decision|question|finding)"/);
  assert.deepEqual(items(db, importProject(db, again).id).map(({ kind, status, title }) => [kind, status, title]), all.map(({ kind, status, title }) => [kind, status, title]));
});

test("a project without any of it stays exactly as it is, and one in English is told in English", () => {
  const plain = { items: [{ id: 1, kind: "note", title: "a", body: "b" }], links: [{ from: 1, to: 1, relation: "relates" }] }, kept = settled(plain);
  assert.ok(kept.items === plain.items && kept.links === plain.links);
  const english = settled({ items: [{ id: 1, kind: "decision", status: "done", title: "We plant lime trees", body: "They can cope with the dry summers that we have had." }, { id: 2, kind: "finding", certainty: "outdated", title: "The soil is loose", body: "This was in the plan of 2019." }, { id: 3, kind: "note", title: "The pipes are deep", body: "They are 80 centimetres below the ground." }] }).items;
  assert.deepEqual(english.map(({ kind, body }) => [kind, body.split("\n\n")[0]]), [["note", "This has been decided."], ["note", "This no longer holds."], ["note", "They are 80 centimetres below the ground."]]);
});

test("two entries are joined once, and what no longer holds is nothing to be done", () => {
  const list = (...rows) => rows.map(([id, kind, more]) => ({ id, kind, title: `Eintrag ${id}`, body: "", ...more })), shape = ({ items: all, links: joined }) => [all.map(({ kind, status }) => `${kind} ${status ?? ""}`.trim()), joined.map(({ from, to, relation }) => `${from} ${relation} ${to}`)];
  // Both contradict each other, and somebody has joined them besides.
  assert.deepEqual(shape(settled({ items: list([1, "note"], [2, "note"]), links: [{ from: 1, to: 2, relation: "contradicts" }, { from: 2, to: 1, relation: "contradicts" }] })), [["note", "note"], ["1 relates 2"]]);
  assert.deepEqual(shape(settled({ items: list([1, "note"], [2, "note"]), links: [{ from: 1, to: 2, relation: "contradicts" }, { from: 2, to: 1, relation: "relates" }] })), [["note", "note"], ["2 relates 1"]]);
  assert.deepEqual(shape(settled({ items: list([1, "question", { status: "open", certainty: "outdated" }], [2, "decision", { status: "open", successor: 3 }], [3, "decision", { status: "active" }]), links: [{ from: 2, to: 3, relation: "supports" }] })), [["note", "note", "task active"], ["2 supports 3"]]);
  // What has been settled holds nothing up any more: a note is never done, so the task would wait for ever.
  assert.deepEqual(shape(settled({ items: list([1, "decision", { status: "done" }], [2, "decision", { status: "open" }], [3, "task", { status: "open" }], [4, "note"]), links: [1, 2, 4].map((from) => ({ from, to: 3, relation: "blocks" })) })), [["note", "task open", "task open", "note"], ["1 relates 3", "2 blocks 3", "4 blocks 3"]]);
  // Two that name each other are still joined by one link only.
  assert.equal(settled({ items: list([1, "finding", { successor: 2 }], [2, "finding", { successor: 1 }]) }).links.length, 1);
  // A successor that is not part of it is not named. A text that has no room left stays whole, and the entry says the rest beside it.
  const [gone, full, ruled, crowded] = settled({ items: list([1, "finding", { successor: 9 }], [2, "decision", { status: "done", body: "x".repeat(1_000_000) }], [3, "finding", { certainty: "outdated", successor: 1, body: "y".repeat(999_990), metadata: [{ name: "Ort", value: "Hof" }, { name: "hinweis", value: "Nur für Kinder." }] }],
    [4, "finding", { certainty: "uncertain", body: "z".repeat(999_990), metadata: Array.from({ length: 30 }, (_, at) => ({ name: `Angabe ${at}`, value: "x" })) }]), links: [{ from: 3, to: 2, relation: "contradicts" }] }).items;
  assert.deepEqual([gone.body, full.kind, full.body.length, full.metadata], ["Das gilt nicht mehr.", "note", 1_000_000, [{ name: "Hinweis", value: "Das ist so entschieden." }]]);
  assert.deepEqual([ruled.body.length, ruled.metadata], [999_990, [{ name: "Ort", value: "Hof" }, { name: "hinweis", value: "Nur für Kinder." }, { name: "Hinweis 2", value: "Das gilt nicht mehr. Stattdessen gilt „Eintrag 1“. Das widerspricht „Eintrag 2“." }]], "beside what somebody has noted there already");
  assert.deepEqual([crowded.body.length, crowded.metadata.length], [999_990, 30], "no room beside the text does not let it grow past the limit");
  assert.deepEqual(["question", "finding", "topic", "nonsense"].map((kind) => kindNow(kind)), ["task", "note", "topic", "nonsense"]);
  assert.deepEqual([["done", "Achtzig Zentimeter."], ["done", " "], ["open", "Vielleicht einen Meter."]].map(([status, body]) => kindNow("question", status, body)), ["note", "task", "task"]);
});

test("a file keeps its description and a document its text: what a mark said stands beside them", () => {
  const plan = "Der Plan zeigt alle Leitungen unter dem Schulhof.", file = "a".repeat(64), entry = (id, kind, more) => ({ id, kind, title: `Eintrag ${id}`, body: "", ...more });
  const { items: [bare, told, minutes, draft] } = settled({ items: [entry(1, "finding", { file, mime: "image/png", certainty: "outdated" }), entry(2, "decision", { file, mime: "application/pdf", status: "done", body: plan }), entry(3, "document", { body: plan, certainty: "uncertain" }), entry(4, "document", {})], links: [{ from: 4, to: 3, relation: "contradicts" }] });
  const beside = ({ kind, body, metadata }) => [kind, body, metadata.map(({ name, value }) => `${name}: ${value}`).join()];
  assert.deepEqual([bare, told, minutes, draft].map(beside), [["note", "", "Hinweis: Das gilt nicht mehr."], ["note", plan, "Hinweis: Das ist so entschieden."], ["document", plan, "Hinweis: Das ist noch unsicher."], ["document", "", "Hinweis: Das widerspricht „Eintrag 3“."]]);
  // Somebody still has to say what the picture shows.
  assert.deepEqual([bare, told].map(missingDescription), [true, false]);
  assert.equal(descriptionOf(told).text, plan);
});

const fullFields = Array.from({ length: 30 }, (_, at) => ({ name: `Feld ${at}`, value: "Belegt" }));
test("a full text with all details occupied survives opening, import and another round trip", t => {
  const { db, home } = setup(t), body = "x".repeat(1_000_000);
  const data = yard({ items: [{ id: 76, title: "Linden", kind: "finding", body, certainty: "uncertain", metadata: fullFields }], links: [] });
  const check = (space, project) => {
    const [main, note, ...more] = items(space, project);
    assert.equal(main.body.length, body.length);
    assert.ok(main.body === body);
    assert.deepEqual(main.metadata, fullFields);
    assert.deepEqual([main.kind, note.kind, note.parent, note.body, more.length], ["note", "note", main.id, "Das ist noch unsicher.", 0]);
    assert.deepEqual(links(space, project).map(({ from, to, relation }) => [from, to, relation]), [[main.id, note.id, "relates"]]);
    return exportProject(space, project);
  };
  const dir = path.join(home, "earlier"), earlier = openWorkspace(dir), { id } = createProject(earlier, "Schulhof");
  const main = addItem(earlier, id, { title: "Linden", kind: "note", body, metadata: fullFields });
  earlier.write(() => {
    earlier.run("UPDATE items SET kind = 'finding', certainty = 'uncertain' WHERE id = ?", main.id);
    earlier.touch(id, "Du", "wie früher", main.id);
  });
  earlier.close();
  for (let run = 0; run < 2; run++) {
    const space = openWorkspace(dir);
    try { check(db, importProject(db, check(space, id)).id); } finally { space.close(); }
  }
  const once = check(db, importProject(db, data).id);
  check(db, importProject(db, once).id);
});

test("when all details are taken a remark is never a missing attachment or document description", t => {
  const { db } = setup(t), bytes = Buffer.from("Die Buche."), file = hash("sha256", bytes);
  const data = yard({ items: [{ id: 1, title: "Buche", kind: "finding", body: "", file, fileName: "Baum.txt", mime: "text/plain", certainty: "outdated", metadata: fullFields },
    { id: 2, title: "Plan", kind: "document", body: "", certainty: "uncertain", metadata: fullFields }], links: [], files: { [file]: bytes.toString("base64") } });
  const { id } = importProject(db, data), [attached, document, ...notes] = items(db, id);
  for (const entry of [attached, document]) {
    assert.equal(entry.body, "");
    assert.ok(missingDescription(entry));
    assert.deepEqual(entry.metadata, fullFields);
  }
  assert.deepEqual(notes.map(({ parent, body }) => [parent, body]), [[attached.id, "Das gilt nicht mehr."], [document.id, "Das ist noch unsicher."]]);
  assert.equal(exportProject(db, id).files[file], data.files[file]);
});

test("a title cannot turn into an extra reference in a supplementary note", t => {
  const { db } = setup(t), other = createProject(db, "Garten");
  const foreign = addItem(db, other.id, { kind: "note", title: "Privat" });
  const title = `Plan ![[#${foreign.id}]]`, data = yard({ items: [
    { id: 76, title: "Plan", kind: "document", certainty: "outdated", successor: 88, metadata: fullFields },
    { id: 88, title, kind: "note" }], links: [] });
  const [main, target, note] = items(db, importProject(db, data).id);
  assert.equal(note.parent, main.id);
  assert.equal(note.body, `Das gilt nicht mehr. Stattdessen gilt [[#${target.id}]].`);
});

test("a full Markdown text retains its fields and separate note both on upload and from temporary storage", t => {
  const { db } = setup(t), { id } = createProject(db, "Schulhof"), body = "x".repeat(1_000_000);
  const bytes = Buffer.from('---\ntitle: "Buche"\nastwerk_kind: "finding"\nastwerk_certainty: "uncertain"\nastwerk_metadata: ' + JSON.stringify(JSON.stringify(fullFields)) + '\n---\n' + body);
  const file = { name: "Buche.md", bytes }, [uploaded] = attach(db, id, file, { review: true, actor: "Eine KI" });
  const temporary = addTemporary(db, id, { file }), saved = keepTemporary(db, id, temporary.id, { parent: null }, temporary.revision);
  for (const entry of [uploaded, saved]) {
    assert.ok(entry.body === body);
    assert.deepEqual(entry.metadata, fullFields);
    const notes = items(db, id).filter(note => note.parent === entry.id);
    assert.deepEqual(notes.map(note => [note.body, note.review, note.origin]), [["Das ist noch unsicher.", entry.review, entry.origin]]);
  }
});

test("a legacy Markdown note kept as a document still needs a real description", t => {
  const { db } = setup(t), { id } = createProject(db, "Schulhof");
  const file = { name: "Buche.md", bytes: Buffer.from('---\nastwerk_kind: "finding"\nastwerk_certainty: "outdated"\n---\n') };
  const draft = addTemporary(db, id, { file }), entry = keepTemporary(db, id, draft.id, { kind: "document" }, draft.revision);
  assert.ok(missingDescription(entry));
  assert.equal(entry.body, "");
  assert.equal(entry.metadata[0].value, "Das gilt nicht mehr.");
});

test("a missing successor is kept separately if even the original body is full", async t => {
  const { db, home } = setup(t), body = "x".repeat(1_000_000);
  const old = yard({ todos: { folders: [], assignments: {} }, items: [{ id: 76, title: "Linden", kind: "finding", body, certainty: "outdated", successor: 88, metadata: fullFields },
    { id: 88, title: "Ahorn", kind: "note", body: "" }], links: [] });
  const files = Array.from(vaultFiles(old), ({ path, bytes }) => ({ path, size: bytes.length, read: () => bytes }));
  const { data, report } = await readVault(files.filter(file => file.path !== "Ahorn.md"));
  assert.deepEqual(report.unresolved, ["Ahorn"]);
  const { id } = importProject(db, data), [main, ...notes] = items(db, id);
  assert.ok(main.body === body);
  assert.deepEqual(main.metadata, fullFields);
  assert.ok(notes.some(entry => entry.body.includes("[[Ahorn]]")));
  assert.ok(notes.some(entry => entry.body.includes("Das gilt nicht mehr")));
  assert.ok(notes.every(note => note.parent === main.id));
  assert.equal(links(db, id).length, 2);
  const folder = path.join(home, "vault");
  for (const file of files.filter(file => file.path !== "Ahorn.md")) {
    const name = path.join(folder, file.path);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, file.read());
  }
  const { projects: [created] } = await importFolder(db, folder);
  assert.deepEqual([created.items, created.notes, created.links], [3, 3, 2]);
});

test("an absent successor in a vault is reported and named, never silently dropped", async t => {
  const { db } = setup(t);
  const file = (path, text) => ({ path, size: Buffer.byteLength(text), read: () => Buffer.from(text) });
  const old = file("Eiche.md", '---\nastwerk_kind: "finding"\nastwerk_certainty: "outdated"\nastwerk_successor: "[[Ahorn]]"\n---\nDer Boden ist locker.');
  const { data, report } = await readVault([old]);
  assert.deepEqual(report.unresolved, ["Ahorn"]);
  const { id } = importProject(db, data), [{ body }] = items(db, id);
  assert.match(body, /Ahorn/);
  assert.match(body, /Der Boden ist locker/);
  assert.match(body, /Das gilt nicht mehr/);
  const again = await readVault(Array.from(vaultFiles(exportProject(db, id)), entry => file(entry.path, entry.bytes)));
  assert.equal(items(db, importProject(db, again.data).id)[0].body, body);
  const complete = await readVault([old, file("Ahorn.md", "Der Boden ist fest.")]);
  assert.deepEqual(complete.report.unresolved, []);
  const restored = items(db, importProject(db, complete.data).id);
  assert.ok(restored.find(x => x.title === "Eiche").body.includes(`[[#${restored.find(x => x.title === "Ahorn").id}]]`));
});

test("a malformed export of the old kind is refused as before", (t) => {
  const { db } = setup(t), shadow = { toString: null }, refused = (at, field, value) => { const data = yard(); data.items[at][field] = value; assert.throws(() => importProject(db, data), { status: 400 }, `${field}: ${JSON.stringify(value)}`); };
  for (const value of ["6", "6e0", [6], shadow, -1, 0, 1.5]) refused(6, "successor", value);
  for (const value of ["sicher", shadow, 1, ["confirmed"]]) refused(5, "certainty", value);
  for (const value of ["entschieden", shadow, 1]) refused(2, "status", value);
  for (const metadata of ["Ort: Hof", [null], [{ name: shadow, value: "Hof" }]]) assert.throws(() => importProject(db, yard({ items: [{ id: 1, kind: "document", title: "Plan", body: "", certainty: "uncertain", metadata }], links: [] })), { status: 400 }, JSON.stringify(metadata));
  for (const relation of ["widerspricht", shadow, null]) assert.throws(() => importProject(db, yard({ links: [{ from: 9, to: 8, relation }] })), { status: 400 });
  for (const to of [77, shadow, "8", null]) assert.throws(() => importProject(db, yard({ links: [{ from: 9, to, relation: "contradicts" }] })), { status: 400 });
});

test("a note of an older vault says what its properties said", () => {
  const note = (properties, body = "Sie vertragen die Trockenheit.") => noteFields(`---\ntitle: "Wir pflanzen Linden"\n${properties.map((line) => `astwerk_${line}\n`).join("")}---\n${body}\n`, "Linden.md");
  const pick = ({ kind, status, body }) => [kind, status, body.trimEnd()];
  assert.deepEqual(pick(note(['kind: "decision"', 'status: "done"', 'certainty: "confirmed"'])), ["note", undefined, "Das ist so entschieden. Das ist gesichert.\n\nSie vertragen die Trockenheit."]);
  assert.deepEqual(pick(note(['kind: "question"', 'status: "active"'])), ["task", "active", "Sie vertragen die Trockenheit."]);
  assert.deepEqual(pick(note(['kind: "note"'])), ["note", undefined, "Sie vertragen die Trockenheit."]);
  // A document says it among its details, and those it had stay.
  const plan = note(['kind: "document"', `metadata: '[{"name":"Ort","value":"Hof"}]'`, 'contradicts: "[[Kies]]"']);
  assert.deepEqual([...pick(plan), plan.metadata], ["document", undefined, "Sie vertragen die Trockenheit.", [{ name: "Ort", value: "Hof" }, { name: "Hinweis", value: "Das widerspricht „Kies“." }]]);
  // The other notes do not come along with a single one, so they are named as they are called.
  assert.deepEqual(pick(note(['kind: "finding"', 'certainty: "outdated"', 'successor: "[[Bäume/Ahorn|Wir pflanzen Ahorn]]"', 'contradicts:\n  - "[[Bäume/Kies]]"\n  - "[[Rasen#Pflege]]"'])),
    ["note", undefined, "Das gilt nicht mehr. Stattdessen gilt „Wir pflanzen Ahorn“. Das widerspricht „Kies“. Das widerspricht „Rasen“.\n\nSie vertragen die Trockenheit."]);
});

test("an app that still remembers the old tools is understood", async (t) => {
  const { db, call } = setup(t), { value: { id: project } } = await call("create_project", { name: "Schulhof" });
  await call("add_items", { project, items: [{ kind: "question", title: "Wer gießt die Bäume im Sommer?", parent: null }, { kind: "decision", status: "done", title: "Wir pflanzen Linden", parent: null }, { kind: "decision", title: "Kies oder Rasen", parent: null }, { kind: "finding", title: "Der Boden ist verdichtet", parent: null }] });
  const all = items(db, project), at = (title) => all.find((entry) => entry.title === title);
  assert.deepEqual(all.map(({ kind, status }) => [kind, status]), [["task", "open"], ["note", null], ["task", "open"], ["note", null]]);
  const revision = () => db.get("SELECT rev FROM projects WHERE id = ?", project).rev;
  await call("apply_project_changes", { project, expected_revision: revision(), operations: [
    { op: "create", ref: "@neu", parent: null, fields: { kind: "question", title: "Wie tief liegen die Leitungen?" } },
    { op: "relate", from: at("Wir pflanzen Linden").id, to: at("Der Boden ist verdichtet").id, relation: "contradicts" },
    { op: "edit", id: at("Der Boden ist verdichtet").id, fields: { kind: "finding", title: "Der Boden ist stark verdichtet" } },
  ] });
  assert.deepEqual(links(db, project).map(({ relation }) => relation), ["relates"]);
  assert.deepEqual(items(db, project).slice(3).map(({ kind, title }) => [kind, title]), [["note", "Der Boden ist stark verdichtet"], ["task", "Wie tief liegen die Leitungen?"]]);
  const found = async (kinds) => (await call("search", { project, query: "", kinds })).value.map(({ kind, title }) => [kind, title]).sort();
  assert.deepEqual(await found(["finding"]), [["note", "Der Boden ist stark verdichtet"], ["note", "Wir pflanzen Linden"]]);
  assert.deepEqual(await found(["question"]), [["task", "Kies oder Rasen"], ["task", "Wer gießt die Bäume im Sommer?"], ["task", "Wie tief liegen die Leitungen?"]]);
  assert.equal((await call("record_project_outcome", { project, request_id: randomUUID(), kind: "decision", stage: "planned", text: "Die Linden kommen im Herbst." })).value.recorded, true);
  // How certain something is belongs into the text. An app that still says it apart hears so, instead of losing it unnoticed.
  await assert.rejects(call("update_item", { id: at("Wir pflanzen Linden").id, certainty: "uncertain", expected_revision: 1 }), { status: 400 });
});

test("the history still shows what an entry was, and finds it by what it is now", (t) => {
  const { db } = setup(t), { id } = importProject(db, yard()), of = (title) => items(db, id).find((entry) => entry.title === title).id, linden = of("Wir pflanzen Linden"), ask = of("Wer gießt die Bäume im Sommer?");
  // Two versions as an earlier Astwerk has written them.
  const store = (kind, status, entry) => db.write(() => { db.run("UPDATE items SET kind = ?, status = ? WHERE id = ?", kind, status, entry); db.touch(id, "Du", "", entry); });
  store("decision", "done", linden);
  store("question", "open", ask);
  const kinds = (...wanted) => listChanges(db, id, { kinds: wanted }).changes.filter(({ op }) => op === "updated").map(({ item }) => item.kind);
  assert.deepEqual([kinds("note"), kinds("task"), kinds("topic")], [["decision", "question"], ["decision", "question"], []], "what had been settled, only the version itself knows");
  const { version } = db.get("SELECT max(version) AS version FROM history_versions WHERE project_id = ?", id), then = (...wanted) => snapshot(db, id, { version, kinds: wanted }).items.map((state) => state.id);
  assert.ok(then("note").includes(linden) && !then("task").includes(linden));
  assert.ok(then("task").includes(ask) && !then("note").includes(ask));
  // An open decision that something else had replaced was nothing to be done any more.
  const gravel = of("Kies oder Rasen unter den Bäumen");
  db.write(() => { db.run("UPDATE items SET kind = 'decision', status = 'open', successor_id = ? WHERE id = ?", linden, gravel); db.touch(id, "Du", "", gravel); });
  const { version: next } = db.get("SELECT max(version) AS version FROM history_versions WHERE project_id = ?", id);
  assert.deepEqual(["note", "task"].map((kind) => snapshot(db, id, { version: next, kinds: [kind] }).items.some((state) => state.id === gravel)), [true, false]);
});

/** A data folder with the school yard the way an earlier version has stored it. Entry 7 lies in the trash. */
function oldFolder(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "former-folder-")), dir = path.join(home, "data"), db = openWorkspace(dir), opened = [];
  t.after(() => { for (const each of opened) each.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const id = createProject(db, "Schulhof").id, ids = new Map(), { items: rows, links: pairs } = yard();
  db.write(() => {
    for (const { id: old, parent, title, body } of rows) ids.set(old, addItem(db, id, { kind: "note", title, body, parent: ids.get(parent) ?? null }).id);
    for (const { id: old, kind, status = null, certainty = null, successor } of rows) db.run("UPDATE items SET kind = ?, status = ?, certainty = ?, successor_id = ?, updated_at = '2026-05-01T08:00:00.000Z', review = ? WHERE id = ?", kind, status, certainty, ids.get(successor) ?? null, Number(old === 4), ids.get(old));
    for (const { from, to, relation } of pairs) db.run("INSERT INTO links(project_id, from_id, to_id, relation, created_at) VALUES (?,?,?,?,'2026-05-01T08:00:00.000Z')", id, ids.get(from), ids.get(to), relation);
    db.touch(id, "Du", "wie früher");
  });
  const token = deleteItem(db, ids.get(7)).token;
  db.close();
  return { dir, id, ids, token, open: () => { opened.push(openWorkspace(dir)); return opened.at(-1); } };
}

test("a data folder of an earlier version is brought up to date when it is opened, once and with its history", (t) => {
  const { id, ids, token, open } = oldFolder(t), db = open(), at = (old) => db.get("SELECT kind, status, body, certainty, successor_id AS successor, updated_at AS updated, review FROM items WHERE id = ?", ids.get(old)), rev = () => db.get("SELECT rev FROM projects WHERE id = ?", id).rev;
  const same = { certainty: null, successor: null, updated: "2026-05-01T08:00:00.000Z", review: 0 };
  assert.deepEqual({ ...at(2) }, { kind: "note", status: null, body: "Das ist so entschieden.\n\nSie vertragen die Trockenheit im Sommer.", ...same });
  assert.deepEqual({ ...at(4) }, { kind: "task", status: "open", body: "Der Hausmeister ist drei Wochen lang nicht da.", ...same, review: 1 });
  assert.deepEqual({ ...at(7) }, { kind: "note", status: null, body: `Das gilt nicht mehr. Stattdessen gilt [[#${ids.get(6)}]].\n\nSo stand es im Plan von 2019.`, ...same });
  assert.deepEqual(at(10).kind, "task");
  assert.deepEqual(links(db, id).map(({ from, to, relation }) => [from, relation, to]), [[ids.get(9), "relates", ids.get(8)], [ids.get(6), "supports", ids.get(2)]]);
  // How it was before stays in the history, and what lay in the trash comes back as it is kept now.
  const { version } = db.get("SELECT max(version) AS version FROM history_versions WHERE project_id = ?", id), before = snapshot(db, id, { version: version - 1 }).items;
  assert.deepEqual(before.filter(({ kind }) => ["decision", "question", "finding"].includes(kind)).length, 6);
  assert.equal(db.get("SELECT actor FROM history_log WHERE project_id = ? ORDER BY id DESC LIMIT 1", id).actor, "Astwerk");
  restoreItems(db, token);
  assert.equal(links(db, id).filter(({ from, to }) => from === ids.get(7) && to === ids.get(6)).length, 1);
  // The next start finds nothing left to do.
  const now = rev();
  open();
  assert.equal(rev(), now);
});

test("supplementary notes follow a discarded entry into and out of the trash", t => {
  const { dir, id, ids, token, open } = oldFolder(t), sql = new DatabaseSync(path.join(dir, "astwerk.db"));
  sql.prepare("UPDATE items SET body = ?, metadata = ?, review = 1 WHERE id = ?").run("x".repeat(1_000_000), JSON.stringify(fullFields), ids.get(7));
  sql.close();
  const db = open();
  assert.ok(!items(db, id).some(entry => entry.parent === ids.get(7)));
  restoreItems(db, token);
  const [note] = items(db, id).filter(entry => entry.parent === ids.get(7));
  assert.ok(note.review);
  assert.ok(note.body.includes(`[[#${ids.get(6)}]]`));
  assert.ok(links(db, id).some(edge => edge.from === ids.get(7) && edge.to === note.id));
});

test("a failed conversion still exports the original marks and text to JSON and Markdown", async t => {
  const { dir, id, ids, open } = oldFolder(t), sql = new DatabaseSync(path.join(dir, "astwerk.db")), body = "x".repeat(1_000_000);
  sql.prepare("UPDATE items SET body = ?, metadata = ? WHERE id = ?").run(body, JSON.stringify(fullFields), ids.get(8));
  sql.exec("UPDATE items SET updated_at = created_at; CREATE TRIGGER stubborn BEFORE INSERT ON items BEGIN SELECT RAISE(ABORT, 'so nicht'); END;");
  sql.close();
  t.mock.method(console, "error", () => {});
  const data = exportProject(open(), id), { db } = setup(t);
  const vault = await readVault(Array.from(vaultFiles(data), ({ path, bytes }) => ({ path, size: bytes.length, read: () => bytes })));
  for (const saved of [data, vault.data]) {
    const all = items(db, importProject(db, saved).id), full = all.find(entry => entry.title === "Zwei Kastanien sind krank");
    assert.ok(full.body === body);
    assert.deepEqual(full.metadata, fullFields);
    assert.ok(all.some(entry => entry.parent === full.id && entry.body === "Das ist noch unsicher."));
    assert.match(all.find(entry => entry.title === "Die Kastanien sind gesund").body, /widerspricht/);
  }
});

test("a project that cannot be brought up to date stops neither the start nor the others", (t) => {
  const { dir, id, ids, open } = oldFolder(t), sql = new DatabaseSync(path.join(dir, "astwerk.db")), other = 900;
  sql.exec(`INSERT INTO projects(id, name, created_at, updated_at) VALUES (${other}, 'Zweites', '2026-05-01T08:00:00.000Z', '2026-05-01T08:00:00.000Z');
    INSERT INTO items(id, project_id, kind, title, status, created_at, updated_at) VALUES (901, ${other}, 'question', 'Wer hat den Schlüssel?', 'open', '2026-05-01T08:00:00.000Z', '2026-05-01T08:00:00.000Z');
    CREATE TRIGGER stubborn BEFORE UPDATE ON items WHEN OLD.id = ${ids.get(2)} BEGIN SELECT RAISE(ABORT, 'so nicht'); END;`);
  sql.close();
  const said = t.mock.method(console, "error", () => {}), db = open(), kind = (entry) => db.get("SELECT kind FROM items WHERE id = ?", entry).kind;
  assert.deepEqual([kind(ids.get(2)), kind(ids.get(4)), kind(901)], ["decision", "question", "task"], "all of a project or nothing of it");
  assert.match(said.mock.calls[0].arguments[0], new RegExp(`Projekt #${id}: so nicht`));
  // What leaves this folder says in its texts what the project itself could not be made to say.
  const { items: out, links: joined } = exportProject(db, id), of = (old) => out.find((entry) => entry.id === ids.get(old));
  assert.deepEqual([of(2).kind, of(2).body, of(8).body], ["note", "Das ist so entschieden.\n\nSie vertragen die Trockenheit im Sommer.", "Das ist noch unsicher."]);
  assert.doesNotMatch(JSON.stringify([out, joined]), /"(?:certainty|successor|contradicts|decision|question|finding)"/);
});

test("a program of the version before may go on writing into the open folder", async (t) => {
  const { db, call } = setup(t), { value: { id: project } } = await call("create_project", { name: "Schulhof" }), at = "2026-05-01T08:00:00.000Z";
  const older = new DatabaseSync(path.join(db.dir, "astwerk.db"));
  t.after(() => older.close());
  const write = (id, title, certainty) => older.prepare("INSERT INTO items(id, project_id, kind, title, body, certainty, created_at, updated_at) VALUES (?,?,'finding',?,'Das sagt der Gärtner.',?,?,?)").run(id, project, title, certainty, at, at);
  const seen = async () => (await call("inspect_project", { project, view: "entries" })).value;
  write(501, "Der Boden ist locker", "uncertain");
  await seen();
  assert.deepEqual(items(db, project).map(({ kind, body }) => [kind, body]), [["note", "Das ist noch unsicher.\n\nDas sagt der Gärtner."]]);
  // A project this once failed for is not tried again and again.
  const said = t.mock.method(console, "error", () => {});
  older.exec("CREATE TRIGGER stubborn BEFORE UPDATE ON items WHEN OLD.id = 502 BEGIN SELECT RAISE(ABORT, 'so nicht'); END;");
  write(502, "Die Kastanien sind krank", "confirmed");
  for (let round = 0; round < 3; round++) { older.prepare("UPDATE projects SET name = ? WHERE id = ?").run(`Schulhof ${round}`, project); await seen(); }
  assert.equal(said.mock.callCount(), 1);
});

test("a change from before is taken back completely, with what its marks said", (t) => {
  const { dir, id, open } = oldFolder(t);
  // The last change of the earlier version took the last of its marks away.
  const before = openWorkspace(dir), own = createProject(before, "Zaun").id, [wood, wire] = ["Der Zaun wird aus Holz", "Der Zaun wird aus Draht"].map((title) => addItem(before, own, { kind: "note", title, body: "So stand es im Plan.", parent: null }).id);
  before.write(() => {
    before.run("UPDATE items SET kind = 'decision', status = 'open', certainty = 'outdated' WHERE id = ?", wood);
    before.run("INSERT INTO links(project_id, from_id, to_id, relation, created_at) VALUES (?,?,?,'contradicts','2026-05-01T08:00:00.000Z')", own, wood, wire);
    before.touch(own, "Du", "wie früher", wood);
  });
  const { undo_token: token } = changeProject(before, own, undefined, () => {
    before.run("UPDATE items SET kind = 'note', status = NULL, certainty = NULL, body = 'Neu.' WHERE id = ?", wood);
    before.run("DELETE FROM links WHERE project_id = ?", own);
    before.touch(own, "Du", "geändert", wood);
    return {};
  });
  before.close();
  const db = open();
  assert.equal(items(db, own)[0].body, "Neu.");
  undoChange(db, own, token, "Du");
  assert.deepEqual(items(db, own).map(({ kind, status, body }) => [kind, status, body]), [["note", null, `Das gilt nicht mehr. Das widerspricht [[#${wire}]].\n\nSo stand es im Plan.`], ["note", null, "So stand es im Plan."]]);
  assert.deepEqual(links(db, own).map(({ from, to, relation }) => [from, relation, to]), [[wood, "relates", wire]]);
  assert.notEqual(own, id);
});
