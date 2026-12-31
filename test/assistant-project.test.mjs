// Project-specific assistant work: margin notes, filing, description drafts and verification against the current vision.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { aiPrograms, finding, note } from "./ai-program.mjs";
import { assistant, messages, only, ROOT, until } from "./assistant-fixture.mjs";

test("Notes can be moved, put away, brought back and turned into entries", only, async (t) => {
  const { ok, refused, project, edit, allow, look, map, programs } = await assistant(t), { id } = await project("Ausleihe"), other = await project("Anderes", { title: "Eintrag" });
  await allow([id]);
  const findings = [
    ["Die Klappe klemmt.", "Teste die Rückgabe nach der Reparatur."],
    ["Der Lesesaal ist gesperrt.", "Ändere den Aushang."],
    ["Spenden decken nur Januar.", "Prüfe die Anschubfinanzierung."],
    ["Der Aufzug ist defekt.", "Kennzeichne den barrierefreien Nebeneingang."],
  ];
  const texts = findings.map(parts => parts.join(" "));
  for (const [at, [observation, action]] of findings.entries()) {
    await ok("POST", `/projects/${id}/items`, { title: `Eintrag ${at}`, body: observation, kind: "note", parent: null });
    programs.set({ answers: [finding(observation, observation, action)] });
    assert.ok((await look(id)).newId);
  }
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
  assert.deepEqual(made, [["task", findings[0][1], texts[0]], ["note", findings[2][0], texts[2]]]);
  assert.deepEqual([(await map(id)).annotations, (await hidden()).length], [[], 1]);
  await refused(404, "POST", `/assistant/${id}/restore`, { id: fourth.id });
  // A new formulation cannot bring back a discarded finding on the same passages.
  const [quote] = findings[3];
  await edit(id, fourth.refs[0], { body: quote + " Der Lesesaal öffnet später." });
  programs.set({ answers: [finding(quote, "Der Fahrstuhl ist außer Betrieb.", "Zeige den Weg zur Rampe.")] });
  const result = await look(id);
  assert.deepEqual([result.newId, result.pending, programs.calls("question").length, programs.calls("review").length], [undefined, false, 5, 4]);
});

test("M6/F14: converting a model note to task or note never splits the boundary grapheme", only, async t => {
  const { allow, ok, project, look, programs, dir, app } = await assistant(t);
  const cases = [];
  for (const action of ["todo", "note"]) for (const [prefix, symbol] of [[178, "🌳"], [179, "🌳"], [178, "e\u0301"], [179, "e\u0301"], [178, "👩‍🔬"]]) {
    const { id } = await project("Fall " + cases.length, { title: "Eintrag" });
    const first = "Test ".repeat(35).padEnd(prefix, "a"), long = first + symbol + " Inhalt";
    const parts = action === "todo" ? ["Fehler.", long] : [long, "Prüfe den Text."];
    cases.push({ id, action, parts, expected: first + (prefix + symbol.length <= 180 ? symbol : "") });
  }
  await allow(cases.map(row => row.id));
  for (const { id, action, parts } of cases) {
    programs.set({ answers: [finding("Eintrag", ...parts)] });
    const { newId } = await look(id);
    assert.ok(newId);
    await ok("PATCH", `/assistant/${id}/${newId}`, { action });
  }
  const exit = new Promise(resolve => app.child.once("exit", resolve));
  app.child.kill();
  await exit;
  const copy = new DatabaseSync(path.join(dir, "astwerk.db"), { readOnly: true });
  try {
    for (const { id, action, parts, expected } of cases) {
      const row = copy.prepare("SELECT kind, title, body FROM items WHERE project_id = ? ORDER BY id DESC LIMIT 1").get(id);
      assert.deepEqual([row.kind, row.title, row.body], [action === "todo" ? "task" : "note", expected, parts.join(" ")]);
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
  const { project, change, allow, look, map, programs, ok, refused } = await assistant(t);
  const quote = "Only copies are on display at the museum.", goal = "Each exhibit must be clearly labelled.";
  const { id, entries: [topic, task, document] } = await project("Museum", { kind: "topic", title: "Exhibits" },
    { kind: "task", title: "Label all copies" }, { kind: "document", title: "Museum plan", body: quote + " The labels do not identify them as copies." });
  const vision = goal + " The museum is open to everyone. ".repeat(80) + "Protect the originals.";
  const vision_check = { reference: "Protect the originals.", approach: "I checked the exhibition plans for original works.",
    result: "Only copies will be on display, keeping the originals in storage.", aligned: true };
  await change(id, { vision, confirmed: true }, "PUT", "/context/vision");
  await allow([id]);
  const answer = check => finding([quote, goal], "The labels omit the distinction between copies and originals.", "Label the copies separately.", { vision_check: check });
  for (const check of [undefined, { ...vision_check, aligned: false }, { ...vision_check, reference: "A statement from another project." }]) {
    programs.set({ answers: [answer(check)] });
    const result = await look(id);
    assert.deepEqual([result.newId, result.pending, result.annotations], [undefined, true, []]);
  }
  programs.set({ answers: [answer(vision_check)] });
  const { newId, annotations: [annotation] } = await look(id);
  assert.ok(newId);
  assert.deepEqual([annotation.vision, annotation.stale, annotation.refs], [true, false, [document]]);
  const { events } = await ok("GET", `/projects/${id}/journal?reads=1`);
  const { vision_key, ...comparison } = events.find(event => event.operation === "assistant_annotation").visionCheck;
  assert.deepEqual(comparison, vision_check);
  assert.match(vision_key, /^[0-9a-f]{64}$/);
  assert.ok(!programs.calls("question").at(-1).input.includes(vision_check.reference));
  assert.ok(programs.calls("review").at(-1).input.includes(vision_check.reference));
  assert.ok(!JSON.stringify(programs.calls()).includes(vision_key));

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
  await change(id, { vision: "Explain the copies in the exhibition guide.", confirmed: true }, "PUT", "/context/vision");
  assert.equal((await map(id)).annotations[0].stale, true);
});

test("changing confirmed instructions during analysis discards the old draft before another model call", only, async t => {
  const { project, change, allow, look, programs } = await assistant(t);
  const { id } = await project("Stadtarchiv", { title: "Testausstellung" });
  await allow([id]);
  for (const [section, fields] of [["rules", { body: "Die Adresse nie angeben." }], ["vision", { vision: "Schütze die Originale.", confirmed: true }]]) {
    programs.forget();
    programs.set({ answers: [finding("Testausstellung", "Die Öffnungszeit fehlt.", "Prüfe den Aushang.", { wait: 650 })] });
    const running = look(id);
    await until(() => programs.calls("question").length, "the first look");
    await change(id, fields, "PUT", "/context/" + section);
    const { annotations, pending, running: active } = await running;
    assert.deepEqual([annotations.length, pending, active, programs.calls("review").length], [0, true, false, 0]);
  }
});

test("the board can keep old notes without sending them or older versions to either pass", only, async t => {
  const { ok, project, change, edit, allow, look, map, store, programs, asked } = await assistant(t);
  const old = "Alte Elektrik", deleted = "Geschützter Bericht", legacy = "Frühere Randnotiz. Der Entwurf bleibt lokal.";
  const { id, entries: [entry, gone] } = await project("Vormalige Werkstatt", { title: old, body: "Alte Fassung" }, { title: deleted, body: "Altes Protokoll" });
  await allow([id], { mode: "agent" });
  programs.set({ answers: [note("Neuer Freitext ohne Beleg.", [entry])] });
  const result = await look(id);
  assert.deepEqual([result.pending, result.annotations, programs.calls("review").length], [false, [], 0]);

  // Simulate an existing board whose checkpoint still contains former titles.
  store(db => {
    const saved = db.prepare("SELECT checkpoint FROM assistant_state WHERE project_id = ?").get(id).checkpoint;
    assert.ok(!saved.includes(old) && !saved.includes(deleted));
    const checkpoint = JSON.parse(saved);
    checkpoint.entries[entry].title = old;
    checkpoint.entries[gone].title = deleted;
    db.prepare("UPDATE assistant_state SET checkpoint = ? WHERE project_id = ?").run(JSON.stringify(checkpoint), id);
    const add = db.prepare("INSERT INTO assistant_ink (project_id, created_at, text, refs, status) VALUES (?, ?, ?, ?, ?)");
    add.run(id, new Date().toISOString(), legacy, JSON.stringify([entry]), "visible");
    add.run(id, new Date().toISOString(), "Verworfener Entwurf", JSON.stringify([gone]), "discarded");
  });
  const quote = "Die Lampe am Eingang flackert.";
  await change(id, { name: "Bibliothek" });
  await edit(id, entry, { title: "Lichtschalter", body: quote });
  await ok("DELETE", `/items/${gone}?expected_revision=${(await ok("GET", "/projects/" + id)).project.rev}`);
  programs.forget();
  programs.set({ answers: [{ say: { read: gone } }, finding(quote, "Die Eingangsbeleuchtung flackert.", "Lass die Lampe prüfen.")] });
  assert.ok((await look(id)).newId);
  const [first, second] = programs.calls("question"), [review] = programs.calls("review");
  assert.equal(JSON.parse(messages(second).at(-1).content).data, null);
  for (const { input } of [first, second, review]) {
    assert.ok(input.includes(quote));
    for (const value of [old, deleted, legacy, "Vormalige Werkstatt", "Alte Fassung", "Altes Protokoll", "Verworfener Entwurf"])
      assert.ok(!input.includes(value), value);
  }
  for (const data of [...asked(), ...asked("review")]) {
    assert.equal(data.deletedCount, 1);
    for (const field of ["previousName", "deleted", "previousRemarksOnlyForAvoidingRepetition", "activity", "journal", "candidate", "earlier"])
      assert.ok(!(field in data), field);
  }
  await ok("PUT", "/assistant", { enabled: false });
  const [current, previous] = (await map(id)).annotations;
  assert.deepEqual([current.unchecked, previous.text, previous.refs], [true, legacy, [entry]]);
  await ok("PATCH", `/assistant/${id}/${previous.id}`, { action: "note" });
  const adopted = (await ok("GET", "/projects/" + id)).items.find(item => item.body === legacy);
  assert.equal(adopted.title, "Frühere Randnotiz.");
});

test("board refresh observes note visibility, position, permissions and changed sources without asking the model again", only, async t => {
  const { ok, project, edit, allow, look, map, programs } = await assistant(t);
  const quote = "Der Aufzug ist defekt.";
  const { id, entries: [source, other] } = await project("Museum", { title: "Aufzug", body: quote }, { title: "Eintrittspreise" });
  await allow([id]);
  const revision = () => ok("GET", `/projects/${id}/rev`);
  const initial = await revision();
  assert.equal(initial.inkRevision, null);
  programs.set({ answers: [finding(quote, quote, "Prüfe den Weg zur Rampe.")] });
  const { inkRevision, newId } = await look(id), url = `/assistant/${id}`;
  assert.ok(inkRevision);
  assert.equal((await revision()).inkRevision, inkRevision);
  const moved = await ok("PATCH", url + "/" + newId, { action: "move", x: 8, y: 12 });
  assert.notEqual(moved.inkRevision, inkRevision);
  assert.equal((await revision()).inkRevision, moved.inkRevision);
  assert.equal((await ok("PATCH", url + "/" + newId, { action: "hide" })).inkRevision, null);
  assert.equal((await revision()).inkRevision, null);
  assert.equal((await ok("POST", url + "/restore", { id: newId })).inkRevision, moved.inkRevision);
  assert.equal((await revision()).rev, initial.rev);
  await edit(id, other, { body: "Eintritt frei." });
  assert.equal((await map(id)).annotations[0].stale, false);
  await edit(id, source, { body: "Der Aufzug läuft wieder." });
  const updated = await map(id);
  assert.equal(updated.annotations[0].stale, true);
  assert.notEqual(updated.inkRevision, moved.inkRevision);
  assert.equal((await revision()).inkRevision, updated.inkRevision);
  await ok("PUT", "/assistant", { enabled: false });
  const disabled = await map(id);
  assert.notEqual(disabled.inkRevision, updated.inkRevision);
  assert.deepEqual([disabled.enabled, disabled.annotations[0].unchecked], [false, true]);
  await edit(id, source, { body: "Die Abnahme ist abgeschlossen." });
  assert.notEqual((await revision()).inkRevision, disabled.inkRevision);
  assert.deepEqual([programs.calls("question").length, programs.calls("review").length], [1, 1]);
});

test("ideas require consent, distinct passages and agreement from the reviewer", only, async t => {
  const { ok, project, edit, choice, allow, look, programs } = await assistant(t);
  const effort = "Wir verschicken jeden Brief einzeln.", tool = "Der Seriendruck ist eingerichtet.";
  const { id, entries: [mail, printer] } = await project("Post", { title: "Versand", body: effort }, { title: "Drucker", body: tool });
  const observation = "Die Briefe werden einzeln verschickt, obwohl der Seriendruck eingerichtet ist.", action = "Teste den Seriendruck an der nächsten Sendung.";
  const idea = finding([effort, tool], observation, action, { kind: "idea" });
  const check = async (answer, reviews) => {
    programs.set({ answers: [answer] });
    const result = await look(id);
    assert.deepEqual([result.pending, programs.calls("review").length], [false, reviews]);
    return result.annotations;
  };
  assert.equal((await allow([id])).ideas, false);
  assert.deepEqual(await check(idea, 0), []);
  const settings = { enabled: true, ...choice(), projects: [id] };
  assert.equal((await ok("PUT", "/assistant", { ...settings, ideas: true })).ideas, true);
  assert.equal((await ok("PUT", "/assistant", settings)).ideas, true, "changing the project list preserves the preference");
  await edit(id, mail, { body: effort + " Der Versand dauert lange." });
  assert.deepEqual(await check(finding([effort, effort], observation, action, { kind: "idea" }), 0), []);
  await edit(id, mail, { body: effort + " Der Versand kostet Zeit." });
  assert.deepEqual(await check({ ...idea, review: { ...idea.review, kind: "problem" } }, 1), []);
  await edit(id, printer, { body: tool + " Ein Testlauf ist möglich." });
  const [ink] = await check(idea, 2);
  assert.deepEqual([ink.kind, ink.observation, ink.action, ink.refs], ["idea", observation, action, [mail, printer]]);
});

test("a conflicting task is the primary reference, equally plausible sources remain unranked", only, async t => {
  const { ok, project, allow, look, programs, map } = await assistant(t);
  const room = "Der Saal hat zwölf Plätze.", sale = "Zwanzig Karten für die Ausstellung ausgeben.";
  const { id, entries: [plan, task] } = await project("Ausstellung", { title: "Raumplan", body: room }, { kind: "task", title: sale });
  await allow([id]);
  programs.set({ answers: [finding([room, sale], "Es gibt zwanzig Karten für zwölf Plätze.", "Begrenze die Ausgabe auf zwölf Karten.", { kind: "conflict" })] });
  const [first] = (await look(id)).annotations;
  assert.deepEqual([first.kind, first.refs, first.noPrimary], ["conflict", [task, plan], false]);

  const one = "Die Führung beginnt im Foyer.", two = "Treffpunkt für die Führung ist die Terrasse.";
  const add = title => ok("POST", `/projects/${id}/items`, { title, kind: "note", parent: null });
  const left = await add(one), right = await add(two);
  programs.set({ answers: [finding([one, two], "Als Treffpunkt sind Foyer und Terrasse genannt.", "Kläre den Treffpunkt mit der Leitung.", { kind: "conflict" })] });
  const [second] = (await look(id)).annotations;
  assert.deepEqual([second.noPrimary, second.refs], [true, [left.id, right.id]]);
  await ok("PATCH", `/assistant/${id}/${second.id}`, { action: "hide" });
  await ok("POST", `/assistant/${id}/restore`, { id: second.id });
  const [restored] = (await map(id)).annotations;
  assert.deepEqual([restored.noPrimary, restored.refs], [true, second.refs]);
  await ok("DELETE", `/items/${right.id}?expected_revision=${(await ok("GET", "/projects/" + id)).project.rev}`);
  assert.deepEqual((await map(id)).annotations.map(row => row.stale), [true, false]);
});

test("a correction or revocation during review prevents publication", only, async t => {
  const { ok, project, edit, allow, look, programs, store } = await assistant(t);
  const quote = "Der Schlüssel klemmt.";
  const { id, entries: [entry] } = await project("Eingang", { title: "Zugang", body: quote });
  await allow([id]);
  for (const revoke of [false, true]) {
    const source = revoke ? "Der Riegel ist kaputt." : quote;
    if (revoke) await edit(id, entry, { body: source });
    programs.forget();
    programs.set({ slow: 500, answers: [finding(source, source, "Prüfe das Schloss.")] });
    const run = look(id);
    await until(() => programs.calls("review").length, "the second pass");
    if (revoke) await ok("PUT", "/assistant", { enabled: false });
    else await edit(id, entry, { body: "Der Schlüssel passt wieder." });
    const result = await run;
    assert.deepEqual([result.newId, result.annotations, result.running, result.pending], [undefined, [], false, !revoke]);
    assert.equal(store(db => db.prepare("SELECT count(*) AS n FROM assistant_ink").get().n), 0);
    programs.set({ slow: 0 });
    assert.equal((await look(id)).pending, false);
    assert.equal(programs.calls("question").length, revoke ? 1 : 2);
  }
});

test("granting access again cannot restart an earlier look or publish what it read", only, async t => {
  const { project, change, allow, look, programs } = await assistant(t);
  const title = "Die Tür klemmt.", { id } = await project("Zugang", { title });
  await allow([id]);
  for (const phase of ["question", "review"]) {
    programs.forget();
    programs.set({ answers: [finding(title, title, "Prüfe das Scharnier.")], slow: 450 });
    const running = look(id);
    await until(() => programs.calls(phase).length, phase);
    await change(id, { aiAccess: "none" });
    await change(id, { aiAccess: "write" });
    const result = await running;
    assert.deepEqual([result.pending, result.running, result.annotations], [true, false, []]);
    assert.equal(programs.calls("review").length, phase === "review" ? 1 : 0);
  }
  programs.set({ slow: 0 });
  assert.equal((await look(id)).pending, false);
});
