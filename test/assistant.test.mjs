// The project assistant: what it needs before it may read, what a model gets to see, what of its answer counts, and how it ends.
// The programs of ChatGPT and Claude are stand-ins (ai-program.mjs); no test uses a real one or its account.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "../src/server/http.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { startInstance } from "../tools/instance.mjs";
import { aiPrograms, note } from "./ai-program.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), POSIX = process.platform !== "win32", wait = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, what) { for (const end = Date.now() + 10_000; Date.now() < end; await wait(20)) { const found = await check(); if (found) return found; } assert.fail(`Never happened: ${what}`); }
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Astwerk with both stand-in programs. `allow` tests the connection and switches the assistant on for projects. */
async function assistant(t, { names, data } = {}) {
  const app = await startInstance(ROOT, { data }), programs = data ? null : aiPrograms(path.join(app.dir, "app-konfiguration"), names);
  t.after(() => app.stop());
  const ok = async (method, url, body) => { const { status, body: answer } = await app.call(method, `/api${url}`, body); assert.equal(status, 200, `${method} ${url}: ${JSON.stringify(answer)}`); return answer; };
  const refused = async (status, method, url, body) => { const answer = await app.call(method, `/api${url}`, body); assert.equal(answer.status, status, `${method} ${url}: ${JSON.stringify(answer.body)}`); return answer.body.error; };
  const choice = (more) => ({ provider: "codex", mode: "chatbot", model: "model-large", read: true, ...more });
  return { app, programs, ok, refused, choice, dir: app.dir,
    async allow(projects, more) { await ok("POST", "/assistant/test", choice(more)); return ok("PUT", "/assistant", { enabled: true, ...choice(more), projects }); },
    /** A project with entries: { id, entries }. */
    async project(name, ...entries) { const { id } = await ok("POST", "/projects", { name }), made = []; for (const entry of entries) made.push((await ok("POST", `/projects/${id}/items`, { kind: "note", parent: null, ...entry })).id); return { id, entries: made }; },
    /** Changes the project itself, or puts it away. */
    async change(id, body, method = "PATCH", what = "") { return ok(method, `/projects/${id}${what}`, { ...body, expected_revision: (await ok("GET", `/projects/${id}`)).project.rev }); },
    async edit(id, entry, fields) { return ok("PATCH", `/items/${entry}`, { ...fields, expected_revision: (await ok("GET", `/projects/${id}`)).items.find((item) => item.id === entry).item_revision }); },
    look: (id) => ok("POST", `/assistant/${id}/analyze`, {}), map: (id) => ok("GET", `/assistant/${id}`),
    /** What the model was asked about projects so far, as the data it got. */
    asked: () => programs.calls("question").map(({ input }) => JSON.parse(JSON.parse(input.slice(input.indexOf('[{"role"')))[0].content)),
    store: (fn) => { const db = new DatabaseSync(path.join(app.dir, "astwerk.db")); try { return fn(db); } finally { db.close(); } } };
}
const only = { skip: !POSIX && "the stand-in programs need a POSIX system" };

test("The assistant is off until model, test, projects and reading are chosen", only, async (t) => {
  const { ok, refused, choice, project, change, look, map, programs } = await assistant(t), open = await project("Ausleihe", { title: "Die Bibliothek öffnet sonntags" }), locked = await project("Gesperrt", { title: "Geheim" }), old = await project("Alt", { title: "Abgeschlossen" });
  await change(locked.id, { aiAccess: "none" });
  await change(old.id, {}, "POST", "/archive");
  const off = await ok("GET", "/assistant");
  assert.deepEqual([off.enabled, off.read, off.provider, off.testedAt, off.projects, off.subscriptions], [false, false, "codex", null, [], ["codex", "claude"]]);
  assert.deepEqual([(await look(open.id)).enabled, programs.calls()], [false, []], "nothing is started while it is off");

  assert.deepEqual((await ok("POST", "/assistant/models", { provider: "claude" })).models, ["Claude-Code-Standard", "model-large", "model-small"]);
  const on = (more) => ({ enabled: true, ...choice(), projects: [open.id], ...more });
  assert.match(await refused(400, "PUT", "/assistant", on()), /zuerst die Verbindung testen/);
  assert.match(await refused(400, "POST", "/assistant/test", choice({ model: "model-old" })), /nicht verfügbar/);
  await ok("POST", "/assistant/test", choice());
  for (const [more, reason] of [[{ model: "model-small" }, /testen/], [{ mode: "agent" }, /testen/], [{ provider: "claude" }, /testen/], [{ read: false }, /Leseberechtigung/], [{ projects: [] }, /Projekte auswählen/], [{ projects: undefined }, /Projekte auswählen/]])
    assert.match(await refused(400, "PUT", "/assistant", on(more)), reason);
  assert.match(await refused(403, "PUT", "/assistant", on({ projects: [open.id, locked.id] })), /gesperrt/);
  await refused(409, "PUT", "/assistant", on({ projects: [old.id] }));
  await refused(404, "PUT", "/assistant", on({ projects: [999] }));
  assert.deepEqual([(await ok("GET", "/assistant")).enabled, (await map(open.id)).enabled], [false, false], "a refused choice changes nothing");

  const saved = await ok("PUT", "/assistant", on());
  assert.deepEqual([saved.enabled, saved.projects, saved.model, !!saved.testedAt], [true, [open.id], "model-large", true]);
  await look(locked.id);
  await look(old.id);
  assert.equal(programs.calls("question").length, 0, "projects that were not chosen are never read");
  await change(open.id, { aiAccess: "none" });
  assert.equal((await map(open.id)).enabled, false);
  assert.deepEqual([(await look(open.id)).enabled, programs.calls("question").length], [false, 0], "locking a project counts at once");
  await change(open.id, { aiAccess: "read" });

  programs.forget();
  await ok("GET", "/assistant");
  const again = await ok("PUT", "/assistant", { enabled: false });
  assert.deepEqual([again.enabled, again.read, again.model, again.provider, (await map(open.id)).enabled], [false, false, "model-large", "codex", false]);
  assert.deepEqual(programs.calls(), [], "looking at the settings starts nothing");
  await ok("PUT", "/assistant", on()); // the same choice has been tested
});

test("Wrong input is refused, whatever it is", only, async (t) => {
  const { ok, refused, choice, project, app } = await assistant(t), { id } = await project("Eins", { title: "Eintrag" }), uuid = "0".repeat(8) + "-0000-0000-0000-" + "0".repeat(12);
  const bad = [null, 0, -1, 1.5, 1e300, "x", "", [], {}, true, "9".repeat(400)], fields = { enabled: "PUT /assistant", provider: "POST /assistant/models", mode: "POST /assistant/test", model: "POST /assistant/test", read: "POST /assistant/test", projects: "PUT /assistant", allow: `POST /assistant/requests/${uuid}`, generation: `POST /assistant/requests/${uuid}`, action: `PATCH /assistant/${id}/1`, x: `PATCH /assistant/${id}/1`, id: `POST /assistant/${id}/restore`, remove: "POST /assistant/key" };
  for (const [field, address] of Object.entries(fields)) for (const value of bad) {
    const [method, url] = address.split(" "), base = { "/assistant": { enabled: true, ...choice(), projects: [id] }, "/assistant/test": choice(), "/assistant/key": { provider: "openai" }, [`/assistant/requests/${uuid}`]: { allow: false }, [`/assistant/${id}/1`]: { action: "move", x: 1, y: 1 } }[url] ?? {};
    if (value === true && ["enabled", "read", "remove", "allow"].includes(field)) continue; // that is right
    const { status, body } = await app.call(method, `/api${url}`, { ...base, [field]: value });
    assert.ok(status >= 400 && status < 500, `${address} ${field}=${JSON.stringify(value)}: ${status} ${JSON.stringify(body)}`);
  }
  for (const url of ["/assistant/0", "/assistant/9007199254740991", "/assistant/7"]) await refused(404, "GET", url);
  for (const id of ["9007199254740992", "99999999999999999999", "9".repeat(400)]) {
    const { status, body } = await app.call("GET", "/api/assistant/" + id);
    assert.deepEqual([status, body.code, body.action, body.message], [400, "INVALID_INPUT", "correct_input", body.error]);
  }
  await refused(404, "POST", "/assistant/7/analyze", {});
  assert.equal((await ok("GET", "/assistant")).enabled, false);
});

test("It looks at a chosen project once for every change and keeps what it said", only, async (t) => {
  const { ok, project, edit, change, allow, look, map, programs, asked, store } = await assistant(t), { id, entries: [entry, next] } = await project("Ausleihe", { title: "Die Bibliothek öffnet sonntags", kind: "decision" }, { title: "Umbau" }), empty = await project("Leer"), other = await project("Privat", { title: "Nicht freigegeben" });
  await allow([id, empty.id]);
  const before = await ok("GET", `/projects/${id}`);
  await look(empty.id);
  assert.equal(programs.calls("question").length, 0, "an empty project needs no model");
  programs.set({ answers: [note("Sonntags fehlt das Personal für die Rückgabe. Reicht ein Automat?", [entry])] });
  const first = await look(id), [{ text, refs, status, createdAt }] = first.annotations;
  assert.deepEqual([first.annotations.length, first.newId, text, refs, status, first.pending, first.running], [1, first.annotations[0].id, "Sonntags fehlt das Personal für die Rückgabe. Reicht ein Automat?", [entry], "visible", false, false]);
  assert.ok(Math.abs(Date.now() - Date.parse(createdAt)) < 5000);
  const [question] = asked();
  assert.deepEqual([question.project, question.firstPass, question.delta.map(({ title }) => title)], ["Ausleihe", true, ["Umbau", "Die Bibliothek öffnet sonntags"]]);
  assert.ok(!JSON.stringify(programs.calls()).includes("Nicht freigegeben"), "other projects stay out of it");

  await look(id);
  const { project: after, activity } = await ok("GET", `/projects/${id}`), log = async (reads) => (await ok("GET", `/projects/${id}/journal?limit=100${reads}`)).events.map(({ operation, actor, outcome }) => [operation, actor, outcome]);
  assert.deepEqual([after.rev, activity.length], [before.project.rev, before.activity.length], "a look changes nothing in the project");
  assert.deepEqual((await log("&reads=1"))[0], ["assistant_annotation", "Projektassistent", "ok"]);
  assert.ok((await log("")).every(([operation]) => !operation.startsWith("assistant")), "the journal only mentions it among what was read");
  assert.equal(JSON.parse(store((db) => db.prepare("SELECT data FROM history_events ORDER BY id DESC LIMIT 1").get().data)).model, "codex/model-large");
  await change(id, { parent: null, ids: [next, entry] }, "PUT", "/order");
  assert.equal((await map(id)).pending, true);
  assert.deepEqual([(await look(id)).pending, programs.calls("question").length], [false, 1], "another order is no change of what is known");

  // Silence is an answer too, and what was said before goes along so that it is not said again.
  await edit(id, entry, { body: "Ab März, mit zwei Personen." });
  assert.equal((await map(id)).pending, true);
  programs.set({ answers: [note(null, [entry])] });
  assert.deepEqual([(await look(id)).pending, programs.calls("question").length, programs.calls("review").length], [false, 2, 1]);
  assert.deepEqual(asked()[1].previousRemarksOnlyForAvoidingRepetition, [{ text, status: "visible", refs: [entry] }]);
  assert.deepEqual([asked()[1].firstPass, asked()[1].delta[0].change], [false, "updated"]);

  // A repeated thought never reaches the map, a draft can still be dropped at the second look.
  await edit(id, entry, { body: "Eins" });
  programs.set({ answers: [note("Sonntags fehlt Personal für die Rückgabe: Reicht ein Automat?")] });
  assert.equal((await look(id)).newId, undefined);
  await edit(id, entry, { body: "Zwei" });
  programs.set({ answers: [note("Ein ganz anderer Gedanke über Öffnungszeiten.")], publish: false });
  assert.deepEqual([(await look(id)).newId, (await map(id)).annotations.length], [undefined, 1]);
  assert.equal(store((db) => db.prepare("SELECT count(*) AS n FROM assistant_ink").get().n), 1);
  assert.equal(programs.calls("question").length, 4);
  // A decision that no longer holds must not look like one that does.
  await edit(id, entry, { certainty: "outdated" });
  await look(id);
  await edit(id, next, { body: "Später" });
  await look(id);
  assert.deepEqual(asked().slice(-2).map(({ delta, unchanged }) => [...delta, ...unchanged].find((each) => each.id === entry).certainty), ["outdated", "outdated"]);
  assert.deepEqual([(await map(other.id)).enabled, (await look(other.id)).annotations], [false, []]);
});

test("A failed look is kept, tried again and forgotten once it works", only, async (t) => {
  const { ok, project, allow, look, programs } = await assistant(t), { id } = await project("Ausleihe", { title: "Eintrag" }), error = async () => (await ok("GET", "/assistant")).analyses[0].error;
  await allow([id]);
  const fails = [[{ exit: 1, stderr: "You've hit your usage limit." }, /Nutzungslimit/], [{ exit: 1, stderr: "Boom sk-secret" }, /konnte die Anfrage nicht abschließen/], [{ say: "kein JSON" }, /Modellantwort/], [note("Verweist auf Fremdes.", [999]), /Modellantwort/], [note("x".repeat(421)), /Modellantwort/], [{ say: { text: "Mehr als erlaubt", refs: [], run: "rm" } }, /Modellantwort/], [{ say: { read: 1 } }, /Modellantwort/],
    [note("Mit Werkzeug", [], { before: [{ type: "item.completed", item: { type: "command_execution" } }] }), /konnte die Anfrage/]];
  for (const [answer, reason] of fails) {
    programs.set({ answers: [answer] });
    const { pending, annotations } = await look(id);
    assert.deepEqual([pending, annotations], [true, []], JSON.stringify(answer));
    assert.match(await error(), reason);
  }
  assert.ok(!JSON.stringify(await ok("GET", "/assistant")).includes("sk-secret"), "what a program says about a failure stays out of the board");
  programs.set({ login: "api" });
  await look(id);
  assert.match(await error(), /mit dem Abo anmelden/, "an account that pays per request is not a subscription");
  programs.set({ login: true, models: [["model-new", "Model New"]] });
  await look(id);
  assert.match(await error(), /nicht mehr verfügbar/);
  // Words about limits and a short loss of the connection are no failure.
  programs.set({ models: [["model-large", "Model Large"]], answers: [note("Das usage limit der API ist der Engpass, quota exceeded.", [], { before: [{ type: "error", message: "Reconnecting... 1/5" }, "no JSON"] })] });
  assert.equal((await look(id)).annotations.length, 1);
  assert.equal(await error(), null);
  // Persian joins some letters with a sign of its own; signs that turn the direction of writing around stay out.
  for (const [text, fits] of [["کتابخانه را می\u200cخواهید یکشنبه باز کنید؟", true], ["Umgedreht: \u202enetleg\u202c", false]]) {
    await ok("POST", `/projects/${id}/items`, { title: text.slice(0, 9), kind: "note", parent: null });
    programs.set({ answers: [note(text)] });
    assert.deepEqual([!!(await look(id)).newId, await error() === null], [fits, fits], text);
  }
  const { events } = await ok("GET", `/projects/${id}/journal?reads=1&limit=100`);
  assert.deepEqual([events.filter(({ outcome }) => outcome === "error").length, events[0].outcome], [fails.length + 3, "error"]);
});

test("The programs get nothing but the question", only, async (t) => {
  Object.assign(process.env, { OPENAI_API_KEY: "sk-secret", ANTHROPIC_API_KEY: "sk-ant-secret", HTTPS_PROXY: "http://user:secret@proxy", CODEX_HOME: "/elsewhere" });
  t.after(() => { for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "CODEX_HOME"]) delete process.env[name]; });
  const { project, edit, allow, look, programs, dir } = await assistant(t), home = path.join(dir, "app-konfiguration"), { id, entries: [entry] } = await project("Ausleihe", { title: "Streng vertraulicher Titel" });
  for (const [provider, thought] of [["codex", "Fehlt hier nicht der Vertrag?"], ["claude", "Sonntags könnte ein Automat aushelfen."]]) {
    await allow([id], { provider });
    await edit(id, entry, { body: provider });
    programs.set({ answers: [note(thought)] });
    assert.ok((await look(id)).newId);
  }
  const calls = programs.calls();
  assert.deepEqual(new Set(calls.map(({ kind }) => kind)), new Set(["login", "models", "probe", "question", "review"]));
  for (const { name, kind, args, env, folder, files, input } of calls) {
    assert.deepEqual([files, fs.existsSync(folder), folder.startsWith(dir)], [[], false, false], "an empty folder that is gone afterwards");
    assert.ok(!JSON.stringify([args, env]).includes("secret") && !args.join(" ").includes("vertraulich"), "neither secrets nor content where others can see them");
    assert.deepEqual([env.HOME, "OPENAI_API_KEY" in env || "HTTPS_PROXY" in env || "CODEX_HOME" in env], [home, false]);
    if (["question", "review"].includes(kind)) {
      assert.ok(input.includes("Streng vertraulicher Titel"));
      assert.equal(args[args.indexOf("--model") + 1], "model-large");
      if (name === "codex") assert.deepEqual([args[args.indexOf("--sandbox") + 1], ["shell_tool", "web_search=\"disabled\"", "--ephemeral", "--ignore-user-config", "forced_login_method=\"chatgpt\""].every((each) => args.includes(each)), args.at(-1)], ["read-only", true, "-"]);
      else assert.deepEqual([args[args.indexOf("--tools") + 1], args[args.indexOf("--setting-sources") + 1], args[args.indexOf("--max-turns") + 1], ["--strict-mcp-config", "--no-session-persistence"].every((each) => args.includes(each))], ["", "", "1", true]);
    }
  }
  assert.equal(calls.filter(({ kind }) => kind === "login").length, calls.filter(({ kind }) => kind === "models").length, "the sign-in is checked once for every test, look and list");
  // With the standard model the program decides.
  await allow([id], { provider: "claude", model: "Claude-Code-Standard" });
  assert.ok(!programs.calls("probe").at(-1).args.includes("--model"));
});

test("One look at a time; switching off or closing ends the program and everything it started", only, async (t) => {
  const { ok, app, project, allow, look, map, programs, dir } = await assistant(t), [a, b, c] = [await project("A", { title: "Alpha" }), await project("B", { title: "Beta" }), await project("C", { title: "Gamma" })].map(({ id }) => id);
  await allow([a, b, c]);
  programs.set({ answers: [note("Zu Alpha fällt mir etwas ein.", [], { wait: 700 }), note("Und zu Gamma etwas anderes.")] });
  const first = look(a);
  await until(async () => (await map(a)).running && programs.calls("question").length, "a first look");
  assert.deepEqual([(await look(a)).running, programs.calls("question").length], [true, 1], "a second window does not ask again");
  const second = look(b);
  await wait(50);
  const third = look(c), overtaken = await second;
  assert.deepEqual([overtaken.pending, overtaken.running, programs.calls("question").length], [true, false, 1], "whoever leaves a project does not wait for it");
  assert.equal((await first).annotations.length, 1);
  assert.equal((await third).annotations[0].text, "Und zu Gamma etwas anderes.");

  // Switched off in the middle of a look.
  programs.set({ answers: [{ hang: true }] });
  const cut = look(b), { pid, child } = await until(() => programs.calls("question")[2], "a look that hangs");
  assert.ok(alive(pid) && alive(child));
  await ok("PUT", "/assistant", { enabled: false });
  assert.deepEqual([(await cut).running, (await cut).annotations], [false, []]);
  await until(() => !alive(pid) && !alive(child), "the end of the program and its child");
  assert.equal((await ok("GET", "/assistant")).analyses.find(({ project }) => project === b).error, null, "that is no failure");

  // Astwerk is closed in the middle of a look: nothing goes on, and the next start can look at once.
  await ok("PUT", "/assistant", { enabled: true, provider: "codex", mode: "chatbot", model: "model-large", read: true, projects: [b] });
  programs.set({ answers: [{ hang: true }] });
  look(b).catch(() => {});
  const left = await until(() => programs.calls("question")[3], "a look that hangs");
  const copy = `${dir}-next`;
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  app.child.kill();
  await new Promise((done) => (app.child.exitCode === null && app.child.signalCode === null ? app.child.once("exit", done) : done()));
  await until(() => !alive(left.pid) && !alive(left.child), "the end of the program and its child");
  assert.ok(!/Error|at .*\.mjs/.test(app.log()), app.log());
  fs.cpSync(dir, copy, { recursive: true });
  const next = await assistant(t, { data: copy }), state = await next.map(b);
  assert.deepEqual([state.running, state.pending, state.enabled], [false, true, true]);
});

test("What changes during a look waits for the next one", only, async (t) => {
  const { ok, project, change, allow, look, map, programs, asked } = await assistant(t), { id } = await project("Ausleihe", { title: "Eins" });
  await allow([id]);
  programs.set({ answers: [note("Zu Eins fällt mir etwas ein.", [], { wait: 500 })] });
  const run = look(id);
  await until(() => programs.calls("question").length, "a look");
  await ok("POST", `/projects/${id}/items`, { title: "Zwei", kind: "note", parent: null });
  assert.deepEqual([(await run).pending, (await run).annotations.length], [true, 1]);
  await look(id);
  assert.deepEqual([asked()[1].delta.map(({ title }) => title), asked()[1].changedCount, (await map(id)).pending], [["Zwei"], 1, false]);
  // The project is locked while the model thinks: its answer is thrown away.
  await ok("POST", `/projects/${id}/items`, { title: "Drei", kind: "note", parent: null });
  programs.set({ answers: [note("Das darf nicht mehr ankommen.", [], { wait: 500 })] });
  const late = look(id);
  await until(() => programs.calls("question").length === 3, "a look");
  await change(id, { aiAccess: "none" });
  assert.deepEqual([(await late).annotations.length, (await late).running, (await late).enabled, programs.calls("review").length], [1, false, false, 1]);
});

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

test("An agent looks things up, and a large project stays small enough", only, async (t) => {
  const { ok, project, allow, look, programs, asked, app, store } = await assistant(t), { id } = await project("Groß", { title: "Ziel", body: `${"Einleitung. ".repeat(400)}Der Schlüssel liegt im Tresor.` });
  const upload = await fetch(`${app.base}/api/projects/${id}/files?name=protokoll.txt&parent=root`, { method: "POST", headers: { "content-type": "text/plain" }, body: "Im Protokoll steht der Umzug nach Leipzig." });
  assert.equal(upload.status, 200);
  await ok("POST", `/projects/${id}/items`, { title: "Quelle", kind: "source", parent: null, url: "https://example.org/a?key=geheimer-schluessel" });
  await allow([id], { mode: "agent" });
  programs.set({ answers: [{ say: { search: "tresor" } }, { say: { read: (await ok("GET", `/projects/${id}`)).items.find(({ title }) => title === "Ziel").id, offset: 4800 } }, note("Liegt der Schlüssel noch im Tresor, wenn alle in Leipzig sind?")] });
  assert.ok((await look(id)).newId);
  const talk = programs.calls("question").map(({ input }) => JSON.parse(input.slice(input.indexOf('[{"role"'))));
  assert.deepEqual(talk.map(({ length }) => length), [1, 3, 5]);
  assert.match(talk[1][2].content, /Der Schlüssel liegt im Tresor/);
  assert.equal(JSON.parse(talk[2][4].content).remainingReads, 0);
  assert.match(JSON.stringify(asked()[0].delta), /Umzug nach Leipzig/, "the text of an attachment");
  assert.ok(!JSON.stringify(talk).includes("geheimer-schluessel") && JSON.stringify(talk).includes("example.org"), "an address may contain a key");

  store((db) => db.prepare("UPDATE projects SET vision = ? WHERE id = ?").run("Wohin es geht. ".repeat(900), id));
  for (let at = 0; at < 120; at++) await ok("POST", `/projects/${id}/items`, { title: `${at} ${"Titel ".repeat(30)}`, body: "Inhalt ".repeat(900), kind: "note", parent: null });
  await look(id);
  const { input } = programs.calls("question").at(-1);
  assert.ok(input.length < 23_000 + 6000, `${input.length} characters`);
  assert.equal(JSON.parse(JSON.parse(input.slice(input.indexOf('[{"role"')))[0].content).changedCount, 120);
});

test("There is a limit for one day", only, async (t) => {
  const { ok, project, allow, look, programs, store } = await assistant(t), { id } = await project("Ausleihe", { title: "Eintrag" });
  await allow([id]);
  store((db) => { const add = db.prepare("INSERT INTO history_events (project_id, at, operation, outcome, revision, changed, data) VALUES (?, ?, 'assistant_analysis', 'ok', 1, 0, '{}')"); for (let at = 0; at < 24; at++) add.run(id, new Date().toISOString()); });
  assert.deepEqual([(await look(id)).pending, programs.calls("question").length], [true, 0]);
  assert.match((await ok("GET", "/assistant")).analyses[0].error, /Tagesgrenze/);
  store((db) => db.exec("UPDATE history_events SET at = '2020-01-01T00:00:00.000Z' WHERE operation = 'assistant_analysis'"));
  assert.equal((await look(id)).pending, false);
});

test("Codex and Claude Code can ask to become the assistant, the person decides", only, async (t) => {
  const { app, ok, refused, project, change, allow, map, programs, store, dir } = await assistant(t), { id } = await project("Ausleihe", { title: "Eintrag" }), second = await project("Umzug", { title: "Eintrag" }), locked = await project("Gesperrt");
  await change(locked.id, { aiAccess: "none" });
  const request = async (provider, input = {}, name = "request_project_assistant") => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", path.join(ROOT, "bin", "assistant-request.mjs"), dir, provider], stderr: "ignore" }));
    try { const { tools } = await client.listTools(), { content, isError } = await client.callTool({ name, arguments: input }); return { tools: tools.map((tool) => tool.name), text: content[0].text, isError: !!isError }; } finally { await client.close(); }
  };
  const pending = async () => (await ok("GET", "/assistant/pending")).request, answer = ({ id: request, generation }, project, allow = true) => ["POST", `/assistant/requests/${request}`, { allow, project, generation }];
  assert.equal(await pending(), null);
  for (const input of [{ model: "--sandbox" }, { mode: "admin" }, { project: "a\u202eb" }, { project: "x".repeat(201) }, { all: true }]) assert.ok((await request("codex", input)).isError, JSON.stringify(input));
  assert.ok((await request("codex", {}, "list_projects")).isError);
  const asked = await request("codex", { project: "Ausleihe" });
  assert.deepEqual([asked.tools, asked.isError], [["request_project_assistant"], false]);
  assert.ok(!asked.text.includes("Umzug") && /bestätigen/.test(asked.text));
  const first = await pending();
  assert.deepEqual([first.provider, first.project, first.model, first.mode, first.active, first.projects.map(({ name }) => name).sort()], ["codex", "Ausleihe", "Codex-Standard", "agent", null, ["Ausleihe", "Umzug"]]);
  assert.match((await request("codex", { project: "Umzug" })).text, /bereits eine Anfrage/);
  assert.equal((await pending()).id, first.id, "a second request does not push the first one aside");

  await refused(409, ...answer({ ...first, generation: 9 }, id));
  await refused(409, ...answer(first, locked.id));
  await refused(409, ...answer({ ...first, id: first.id.replace(/./, (sign) => (sign === "0" ? "1" : "0")) }, id));
  programs.set({ probe: false });
  await refused(502, ...answer(first, id));
  assert.deepEqual([(await pending()).id, (await map(id)).enabled], [first.id, false], "a failed test leaves everything as it was");
  // Whoever changes their mind while the model is tested is heard at once.
  programs.set({ probe: true, slow: 600 });
  programs.forget();
  const [method, url, body] = answer(first, id), yes = app.call(method, `/api${url}`, body);
  await until(() => programs.calls("probe").length, "the test of the connection");
  assert.deepEqual(await ok(...answer(first, id, false)), { enabled: false });
  assert.deepEqual([(await yes).status, await pending(), (await map(id)).enabled], [409, null, false]);
  programs.set({ slow: 0 });
  await request("codex", { project: "Ausleihe" });
  const next = await pending();
  assert.deepEqual(await ok(...answer(next, id)), { enabled: true });
  const status = await ok("GET", "/assistant");
  assert.deepEqual([status.provider, status.model, status.mode, status.projects, await pending(), (await map(id)).enabled], ["codex", "Codex-Standard", "agent", [id], null, true]);
  await refused(409, ...answer(next, id));

  // The same choice again needs no test, another project joins, another program would replace the choice of the others.
  programs.forget();
  await request("codex");
  assert.deepEqual(await ok(...answer(await pending(), id)), { enabled: true });
  assert.equal(programs.calls().length, 0);
  await request("codex");
  await ok(...answer(await pending(), second.id));
  assert.deepEqual((await ok("GET", "/assistant")).projects.sort(), [id, second.id].sort());
  await request("claude", { model: "model-small", mode: "chatbot" });
  assert.match(await refused(409, ...answer(await pending(), id)), /andere Konfiguration/);
  assert.deepEqual(await ok(...answer(await pending(), id, false)), { enabled: false });
  assert.deepEqual([await pending(), (await map(id)).enabled], [null, true]);
  await allow([id]);
  await request("claude", { model: "model-small", mode: "chatbot" });
  await ok(...answer(await pending(), id));
  assert.deepEqual((({ provider, model, projects }) => [provider, model, projects])(await ok("GET", "/assistant")), ["claude", "model-small", [id]]);

  await request("codex");
  store((db) => db.prepare("UPDATE assistant_requests SET expires = ?").run(Date.now() - 1));
  assert.equal(await pending(), null);
  assert.match((await request("codex")).text, /gesendet/, "an expired request makes room");
  fs.rmSync(path.join(dir, "app-konfiguration", ".local", "bin", "codex"));
  assert.equal(await pending(), null, "nobody can say yes to a program that is not there");
});

/** Only the server, with a stand-in for the web and for the programs that keep keys. */
async function services(t, answers) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "astwerk-dienste-")), db = openWorkspace(dir), closing = new AbortController(), sent = [], bin = path.join(dir, "programme"), KEY = "sk-secret-12345678";
  fs.mkdirSync(bin);
  const program = (name, script) => { fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "$@" >> ${bin}/argv\n${script}\n`, { mode: 0o755 }); return path.join(bin, name); };
  const tools = { keys: program("keys", `for last; do :; done\ncase $1 in store) cat > ${bin}/$last;; lookup) [ -f ${bin}/$last ] && cat ${bin}/$last || exit 1;; clear) rm ${bin}/$last;; esac`), dialog: program("dialog", `echo ${KEY}`) };
  const request = async (url, { headers, body }) => { sent.push({ url, headers, body: body && JSON.parse(body) }); const answer = answers(new URL(url), body && JSON.parse(body)); return answer ? Response.json(answer) : new Response("sk-secret in the error", { status: 401 }); };
  const server = createServer(db, { assistant: { home: path.join(dir, "home"), closing: closing.signal, request, tools } });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { closing.abort(); server.close(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }); server.closeAllConnections(); });
  const call = async (method, url, body) => { const answer = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, { method, headers: body && { "content-type": "application/json" }, body: body && JSON.stringify(body) }); return { status: answer.status, body: await answer.json() }; };
  return { call, sent, db, KEY, argv: () => fs.readFileSync(path.join(bin, "argv"), "utf8"), ok: async (...request) => { const { status, body } = await call(...request); assert.equal(status, 200, JSON.stringify(body)); return body; } };
}
const codeIn = (messages) => JSON.stringify({ code: Number(/"code\\?":(\d+)/.exec(JSON.stringify(messages))[1]) });

test("OpenAI, Anthropic and OpenRouter: the key stays in the keyring", only, async (t) => {
  const router = { id: "maker/model", context_length: 128_000, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["response_format"] };
  const { call, ok, sent, db, KEY, argv } = await services(t, ({ hostname, pathname, search }, body) => {
    if (pathname.endsWith("/chat/completions")) return { choices: [{ finish_reason: "stop", message: { content: codeIn(body.messages) } }] };
    if (pathname === "/v1/messages") return { stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: `\`\`\`json\n${codeIn(body.messages)}\n\`\`\`` }] };
    if (hostname === "api.openai.com") return { data: [{ id: "gpt-6" }, { id: "whisper-1" }, { id: "gpt-5.2-mini" }] };
    if (hostname === "openrouter.ai") return { data: [router, { ...router, id: "maker/model:batch" }, { ...router, id: "maker/small", context_length: 8000 }, { ...router, id: "maker/plain", supported_parameters: [] }] };
    return search.includes("after_id") ? { data: [{ id: "claude-a" }], has_more: false } : { data: [{ id: "claude-b" }, { id: "else" }], has_more: true, last_id: "claude-b" };
  });
  const offers = { openai: ["gpt-5.2-mini", "gpt-6"], anthropic: ["claude-a", "claude-b"], openrouter: ["maker/model"] };
  assert.equal((await ok("GET", "/assistant")).cloudAvailable, true);
  for (const [provider, models] of Object.entries(offers)) {
    assert.deepEqual((({ connected, models, error }) => [connected, models, error])(await ok("POST", "/assistant/models", { provider })), [false, [], null], "without a key there is nothing to ask");
    assert.deepEqual(await ok("POST", "/assistant/key", { provider }), { connected: true, models });
    assert.deepEqual((await ok("POST", "/assistant/models", { provider })).models, models);
    await ok("POST", "/assistant/test", { provider, model: models[0], mode: "chatbot", read: true });
    assert.ok(sent.every(({ url, body }) => !url.includes(KEY) && !JSON.stringify(body ?? "").includes(KEY)));
    assert.equal(sent.at(-1).headers[provider === "anthropic" ? "x-api-key" : "Authorization"], provider === "anthropic" ? KEY : `Bearer ${KEY}`);
  }
  // While it is in use, a key can be neither changed nor removed.
  const { id } = await ok("POST", "/projects", { name: "Eins" });
  await ok("PUT", "/assistant", { enabled: true, provider: "openrouter", model: "maker/model", mode: "chatbot", read: true, projects: [id] });
  assert.deepEqual((await call("POST", "/assistant/key", { provider: "openrouter", remove: true })).status, 400);
  await ok("PUT", "/assistant", { enabled: false });
  assert.deepEqual(await ok("POST", "/assistant/key", { provider: "openrouter", remove: true }), { connected: false, models: [] });
  assert.equal((await ok("GET", "/assistant")).testedAt, null, "without its key a tested choice counts no more");
  assert.equal((await call("POST", "/assistant/test", { provider: "openrouter", model: "maker/model", mode: "chatbot", read: true })).status, 400);
  assert.ok(!argv().includes(KEY) && !JSON.stringify(db.all("SELECT * FROM assistant_config")).includes(KEY));
});

test("Services that fail say why, without repeating themselves", only, async (t) => {
  let tags = { models: [{ name: "qwen", size: 5, capabilities: ["completion"] }, { name: "bert", size: 5, capabilities: ["embedding"] }, { name: "big:cloud", size: 5, capabilities: ["completion"] }, { name: "far", size: 5, capabilities: ["completion"], remote_host: "https://example.org" }] }, chat = (body) => ({ done: true, message: { content: codeIn(body.messages) } });
  const { call, ok, sent } = await services(t, ({ pathname }, body) => (pathname === "/api/tags" ? tags : pathname === "/api/chat" ? chat(body) : null)), choice = { provider: "ollama", model: "qwen", mode: "chatbot", read: true };
  assert.deepEqual((await ok("POST", "/assistant/models", { provider: "ollama" })).models, ["qwen"], "only models on this computer");
  await ok("POST", "/assistant/test", choice);
  assert.ok(sent.every(({ url }) => url.startsWith("http://127.0.0.1:11434/")));
  chat = () => ({ done: true, done_reason: "length", message: { content: "{" } });
  assert.deepEqual((({ status, body }) => [status, /vollständige/.test(body.error)])(await call("POST", "/assistant/test", choice)), [502, true]);
  tags = null;
  assert.match((await ok("POST", "/assistant/models", { provider: "ollama" })).error, /Ollama ist nicht erreichbar/);
  const { status, body } = await call("POST", "/assistant/key", { provider: "openai" });
  assert.deepEqual([status, /Zugriff abgelehnt/.test(body.error), JSON.stringify(body).includes("sk-secret")], [502, true, false]);
  assert.equal((await ok("POST", "/assistant/models", { provider: "openai" })).connected, false, "a key that does not work is not kept");
});

test("M5: a hard board stop releases the lease, closes the model and allows an immediate second analysis", only, async t => {
  const { dir, app, allow, project, look, programs, store } = await assistant(t);
  const a = await project("Alpha", { title: "Eintrag A" }), b = await project("Beta", { title: "Eintrag B" });
  await allow([a.id, b.id]);
  programs.set({ answers: [note("Alte Antwort für Projekt A.", [], { wait: 4500 }), note("Frische Antwort für Projekt B.")] });
  const first = look(a.id).catch(() => null);
  const { pid, folder } = await until(() => programs.calls("question")[0], "model started");
  const lease = () => store(sql => sql.prepare("SELECT lease FROM assistant_state WHERE project_id = ?").get(a.id).lease);
  const previous = lease();
  assert.ok(previous && alive(pid));
  await assert.rejects(startInstance(ROOT, { data: dir, retries: 0 }), /bereits geöffnet/);
  assert.equal(lease(), previous, "a second, blocked board may not clear a live lease");
  const exit = new Promise(resolve => app.child.once("exit", resolve));
  app.child.kill("SIGKILL");
  await exit;
  await first;
  const stopped = Date.now();
  try {
    const next = await assistant(t, { data: dir });
    try {
      assert.equal(lease(), null);
      const old = await next.map(a.id);
      assert.deepEqual([old.running, old.pending, old.annotations], [false, true, []]);
      assert.equal((await next.look(b.id)).annotations[0].text, "Frische Antwort für Projekt B.");
      const inactive = () => !alive(pid) && !fs.existsSync(folder);
      for (let i = 0; i < 50 && !inactive(); i++) await wait(20);
      assert.ok(inactive(), "an orphaned model program or its working directory survived the board");
      assert.ok(Date.now() - stopped < 4500);
    } finally { await next.app.stop(); }
  } finally {
    // Older versions leave this particular finite stand-in alive until its delay expires.
    for (let i = 0; i < 240 && alive(pid); i++) await wait(25);
    if (!alive(pid)) fs.rmSync(folder, { recursive: true, force: true });
  }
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
    const upload = await use("save_files", { parent: null, files: [{ name: "protokoll.txt", text: quote }] });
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
