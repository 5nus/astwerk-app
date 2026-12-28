// What Astwerk names when somebody wants the texts of a project better: those
// that are jotted down or only for specialists, and documents nobody can find.
import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { factsIn, factsLost } from "../src/server/facts.mjs";
import { checkChanges, checkTexts } from "../src/server/skill-checks.mjs";
import { startInstance } from "../tools/instance.mjs";
import { textsOf } from "./answers.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
let app;
before(async () => { app = await startInstance(ROOT); });
after(() => app.stop());

const GOOD = "Wer ein Rad leiht, bekommt den Schlüssel am Empfang. Die Kaution wird bar bezahlt.";
let last = 0;
const entry = (body, more) => ({ id: ++last, parent: null, kind: "note", file: null, fileName: null, body, ...more });
/** rule → the entries it names, of entries given by a name of their own. */
function found(entries, { links = [], inside = () => true } = {}) {
  const name = new Map(Object.entries(entries).map(([own, { id }]) => [id, own])), id = (own) => entries[own].id;
  return Object.fromEntries(checkTexts({ entries: Object.values(entries), links: links.map(([from, to]) => ({ from: id(from), to: id(to), relation: "supports" })), inside: (each) => inside(name.get(each.id)) }).map(({ rule, ids }) => [rule, ids.map((each) => name.get(each))]));
}

test("a text that is jotted down is named, whole sentences are not", () => {
  assert.deepEqual(found({
    good: entry(GOOD), steps: entry("Das Schloss klemmt. Probe mit zwei Schlüsseln und Öl."), labels: entry("Das Schloss klemmt seit Montag. Quelle: Gespräch mit Kim."), empty: entry(""),
    done: entry("Probe mit zwei Rädern und Regen.", { kind: "task", status: "done" }), source: entry("Messung im Hof ohne Helm.", { kind: "source" }),
  }, { links: [["source", "good"]] }), { "half-sentences": ["steps", "labels", "done", "source"] });
});

test("a text that begins with names for specialists is named, also behind one plain sentence", () => {
  assert.deepEqual(found({
    good: entry(GOOD), code: entry("Die Antwort enthält `next_offset` und die Zahl weiterer Treffer."), path: entry("Die Oberfläche baut alles neu auf (web/library.js)."), hump: entry("Die Funktion indexHierarchy sammelt Aufgaben."), commit: entry("Der Zweig a172f4e ist fertig."), address: entry("Der Bericht steht auf https://example.org/b."),
    second: entry("Beim Blättern fehlt ein Treffer. Die Antwort enthält `next_offset`. Mehr ist nicht bekannt."), third: entry("Beim Blättern fehlt ein Treffer. Das fiel im Test auf. Die Antwort enthält `next_offset`."),
    everyday: entry("Die Alpha 0.4.0 und/oder die Beta laufen am 24.12.2026 um 14:30 Uhr mit JavaScript und PayPal. Das kostet 1.600 € im Jahr."), topic: entry("In `src/web` liegt die Oberfläche.", { kind: "topic" }),
  }), { technical: ["code", "path", "hump", "commit", "address", "second"] });
});

test("topics that speak of themselves are named once there are several", () => {
  const topic = (body) => entry(body, { kind: "topic" }), one = { a: topic("Hier geht es um Räder."), b: topic("Dieses Thema sammelt alles zu Schlössern."), good: topic("Besucher leihen Räder am Empfang.") };
  assert.deepEqual(found(one), {});
  assert.deepEqual(found({ ...one, c: topic("In diesem Bereich steht, was die Werkstatt braucht."), d: topic("This topic is about money."), hers: topic("Hierarchie und Rechte der Helfer legt der Verein fest.") }), { "about-itself": ["a", "b", "c", "d"] });
});

test("a document several entries rest on is named until something in Astwerk stands for it", () => {
  const says = (name) => entry(`Die Bremsen sind zu schwach. Das merkt man bei Regen. Es steht im Bericht ${name}.`), entries = { a: says("docs/pruefung/bremsen.pdf"), b: says("bremsen.pdf"), c: says("docs/pruefung/bremsen.pdf"), once: says("anderes.pdf") };
  assert.deepEqual(found(entries).cited, ["a", "b", "c"]);
  assert.deepEqual(found({ a: entries.a, b: entries.b }).cited, undefined, "two may be chance");
  const source = entry("Der Bericht zeigt, wie lang der Bremsweg ist. Er liegt nicht in Astwerk. Sein Name ist docs/pruefung/bremsen.pdf.", { kind: "source" });
  assert.deepEqual(found({ ...entries, source }, { links: [["source", "a"]] }), {});
  assert.deepEqual(found({ ...entries, file: entry("Der Bericht zeigt, wie lang der Bremsweg ist.", { kind: "document", file: "x", fileName: "Bremsen.pdf" }) }, { links: [["file", "a"]] }), {}, "the file itself is there");
  assert.deepEqual(found(entries, { inside: (name) => name === "once" }), {}, "another branch is not asked about");
});

test("a source or a file nothing leads to is named", () => {
  const source = (more) => entry(GOOD, { kind: "source", ...more }), entries = { alone: source(), linked: source(), file: source({ kind: "note", file: "x", fileName: "Bild.png" }), task: entry(GOOD, { kind: "task" }) }, named = source();
  assert.deepEqual(found({ ...entries, named, note: entry(`${GOOD} Das zeigt [[#${named.id}]].`) }, { links: [["linked", "task"]] }), { alone: ["alone", "file"] });
});

test("no text makes the check slow", () => {
  const many = 200_000;
  for (const body of ["a_".repeat(many), "a/".repeat(many), "`".repeat(many), "aB".repeat(many), "ab1".repeat(many), `${"a".repeat(many)}.pdf`, "x.".repeat(many), "\n".repeat(many), "Hier ".repeat(many), "1.".repeat(many), "12.".repeat(many), "a-".repeat(many), "[[#1".repeat(many), "https://".repeat(many)]) {
    const start = performance.now();
    checkTexts({ entries: [entry(body)], links: [], inside: () => true });
    factsIn(body);
    assert.ok(performance.now() - start < 3000, `${JSON.stringify(body.slice(0, 8))} took ${Math.round(performance.now() - start)} ms`);
  }
});

async function connect(t, env = {}) {
  const client = new Client({ name: "Probe", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", path.join(ROOT, "bin/astwerk.mjs"), "mcp", "--data", app.dir], env: { ...process.env, ...env }, stderr: "ignore" }));
  t.after(() => client.close());
  return async (name, args) => { const { content, isError } = await client.callTool({ name, arguments: args }), [answer, ...more] = textsOf(content); assert.ok(!isError, answer); return { answer, hint: more.find((text) => /^Hinweise von Astwerk [^\n]*Belegen/.test(text)) ?? null }; };
}

test("whoever checks the outline learns about the texts too, and after making many better which are left", async (t) => {
  const call = await connect(t), { id: project } = JSON.parse((await call("create_project", { name: "Werkstatt" })).answer), rev = async () => (await app.call("GET", `/api/projects/${project}/rev`)).body.rev;
  const add = async (kind, title, body, parent = null) => (await app.call("POST", `/api/projects/${project}/items`, { kind, title, body, parent })).body.id;
  const place = await add("topic", "Räder", "Der Verein verleiht Räder an Gäste."), other = await add("topic", "Halle", "Die Halle gehört der Stadt."), notes = [];
  for (let n = 1; n <= 7; n++) notes.push(await add("note", `Beobachtung ${n}`, `Probe mit ${n} Rädern und Regen.`, n > 5 ? other : place));
  const check = (more) => call("inspect_project", { project, view: "structure_check", ...more }), all = (ids) => ids.map((id) => `#${id}`).join(", ");
  assert.match((await check()).hint, new RegExp(`Halbe Sätze oder Stichworte stehen in 7 Texten: ${all(notes)}\\.\n.*bist erst fertig`));
  assert.match((await check({ within: other })).hint, new RegExp(`stehen in 2 Texten: ${all(notes.slice(5))}\\.`));
  assert.equal((await (await connect(t, { ASTWERK_SKILL: "off" }))("inspect_project", { project, view: "structure_check" })).hint, null);
  assert.equal((await call("inspect_project", { project, view: "structure" })).hint, null, "only for whoever wants it better");
  // Four are an ordinary change. Five and more are a job that is not finished yet.
  const better = async (ids, more) => call("apply_project_changes", { project, expected_revision: await rev(), ...more, operations: ids.map((id) => ({ op: "edit", id, fields: { body: "Die Bremsen halten auch bei Regen." } })) });
  assert.equal((await better(notes.slice(0, 5), { preview: true })).hint, null);
  const { hint } = await better(notes.slice(0, 5));
  assert.match(hint, new RegExp(`^Hinweise von Astwerk zu dem, was an Texten und Belegen noch übrig ist[^]*stehen in 2 Texten: ${all(notes.slice(5))}\\.\n[^\n]*nächsten zwanzig`));
  assert.equal((await better(notes.slice(5))).hint, null);
  assert.equal((await check()).hint, null, "nothing left, nothing to say");
});

const LONG = "Der Bericht vom 22.12.2026 nennt 380 MiB und 24 Fehler. Er steht in docs/pruefung/bremsen.pdf, der Stand ist a172f4e, und die Funktion heißt indexHierarchy. Verwandt sind #624 und [[#7]]. Mehr steht auf https://example.org/b.";
test("exact things are recognised in any spelling, and what only looks like one is not", () => {
  assert.deepEqual(Object.fromEntries(factsIn(LONG)), { "2026-12-22": "figure", 380: "figure", 24: "figure", "docs/pruefung/bremsen.pdf": "file", a172f4e: "commit", indexHierarchy: "name", "#624": "reference", "[[#7]]": "mention", "https://example.org/b": "address" });
  assert.deepEqual([...factsIn("Hell und/oder dunkel, 80 km/h, Ein-/Ausgabe, z. B. 3 Räder, Windows/Linux.").keys()], ["80"]);
  assert.deepEqual([...factsIn("Der Zweig feature/alpha-readiness, `next_offset` und `done`.").keys()], ["feature/alpha-readiness", "next_offset"]);
  const lost = (before, now) => factsLost(before, now).map(([fact]) => fact);
  for (const [before, now] of [["am 22.12.2026", "am 22. Dezember 2026"], ["20.000 Euro", "20000 Euro"], ["zwölf Räder", "12 Räder"], ["`next_offset`", "Das Feld heißt next_offset."]]) assert.deepEqual(lost(before, now), [], before);
  assert.deepEqual(lost("Der Preis ist 12 Euro.", "Der Preis ist 14 Euro."), [], "a new figure took its place");
  assert.deepEqual(lost("Der Preis ist 12 Euro.", "Der Preis ist noch offen."), ["12"]);
});

test("what a text no longer says exactly is named, figures only if many texts were worded anew", () => {
  const change = (before, now) => { const old = entry(before, { title: "Bericht" }); return { before: old, after: { ...old, body: now } }; }, rules = (updated, more) => Object.fromEntries(checkChanges({ created: [], updated }, more).filter(({ rule }) => rule === "facts-lost").map(({ text }) => ["text", text]));
  const [one] = [change(LONG, "Der Bericht nennt Fehler und nennt auch die Größe der Anhänge, um die es im Projekt immer wieder geht. Mehr steht hier nicht, auch nicht, wo er zu finden ist. Das bleibt nachzutragen.")];
  assert.match(rules([one]).text, new RegExp(`^Genaue Angaben, die vorher dastanden, fehlen jetzt: "Bericht" \\(#${one.after.id}\\) ohne "docs/pruefung/bremsen\\.pdf", "a172f4e", "indexHierarchy", "#624", "https://example\\.org/b"\\. Was noch stimmt, gehört zurück`));
  // What another entry says is not lost. A project too large to look is not asked about.
  assert.match(rules([one], { others: () => "Beides gehört zu #624 und steht in docs/pruefung/bremsen.pdf auf https://example.org/b." }).text, /ohne "a172f4e", "indexHierarchy"\. Was/);
  assert.deepEqual(rules([one], { others: () => null }), {});
  assert.deepEqual(rules([change("Es sind 24 Fehler.", "Es sind keine Fehler mehr.")]), {}, "somebody may well change one figure");
  const many = Array.from({ length: 5 }, (_, n) => change(`Am Tor ${n + 10} stehen Räder.`, n ? `An Tor ${n + 10} stehen Räder.` : "Am Tor stehen Räder."));
  assert.match(rules(many).text, new RegExp(`fehlen jetzt: "Bericht" \\(#${many[0].after.id}\\) ohne "10"\\. Was`));
  assert.deepEqual(rules(many.slice(1)), {});
});
