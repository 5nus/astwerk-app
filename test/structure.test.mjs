// How a project is arranged: what somebody sees of it at a glance, and what
// stands out by counting alone. Both the map and AI applications go by it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { outlineText, remarkText, topicsOnly } from "../src/server/structure.mjs";
import { WIDE, branchOf, outlineOf, pathOf, remarksOn, topicOf } from "../src/shared/structure.mjs";
import { startInstance } from "../tools/instance.mjs";
import { textsOf } from "./answers.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
/** [id, parent, title, more] → an entry; without `more` a topic. */
const entry = ([id, parent, title, more]) => ({ id, parent, title, position: id, kind: more ? "note" : "topic", body: more ? "" : `Alles über ${title}.`, status: "open", certainty: null, ...more });
const project = (list, links = []) => outlineOf(list.map(entry), links.map(([from, to, relation = "relates"], at) => ({ id: at + 1, from, to, relation })));
const NOTE = { kind: "note" }, TASK = { kind: "task" }, SOURCE = { kind: "source" };
/** Remarks as "rule: IDs". */
const said = (view, touched) => remarksOn(view, touched).map(({ rule, nodes }) => `${rule}: ${nodes.map((node) => node?.entry.id ?? "oben").join(" ")}`);
const touched = (given) => ({ fresh: new Set(), moved: new Set(), renamed: new Map(), left: new Map(), ...given });

test("an outline knows of each entry where it is found", () => {
  const view = project([[1, null, "Räder"], [2, 1, "Schlösser"], [3, 2, "Schlüssel", NOTE], [4, 1, "Reifen", NOTE], [5, null, "Stadt"], [6, null, "Bügel aufstellen", TASK], [7, 5, "Antrag stellen", TASK], [8, 7, "Formular", SOURCE], [9, null, "Übersicht", NOTE]], [[6, 5], [7, 2], [7, 5]]);
  const at = (id) => view.nodes.get(id);
  assert.deepEqual([at(1).topics, at(1).entries, at(5).topics, at(5).entries], [1, 2, 0, 3]);
  assert.deepEqual(view.top.map(({ entry: { id } }) => id), [1, 5, 9]);
  assert.deepEqual([topicOf(at(8)).entry.id, topicOf(at(9)), branchOf(at(3)).entry.id, pathOf(at(3)).map(({ entry: { id } }) => id)], [5, null, 1, [1, 2]]);
  // A task nobody filed is found at the topic it is linked with, one that is filed is only named there.
  assert.deepEqual([at(6).home.entry.id, at(6).linked, at(2).assigned.map(({ entry: { id } }) => id), at(5).assigned], [5, true, [7], []]);
});

test("links in a circle and very deep branches do no harm", () => {
  const deep = project(Array.from({ length: 5000 }, (_, at) => [at + 1, at || null, `Ebene ${at + 1}`]));
  assert.equal(deep.nodes.get(5000).depth, 4999);
  assert.equal(remarksOn(deep).find(({ rule }) => rule === "chain").nodes.length, 5000);
  assert.ok(outlineText(deep, { name: "Tief", revision: 1, check: true }).text.length < 30_000);
  // A task below a topic below a task, each linked to the other.
  const round = project([[1, null, "Klingel prüfen", TASK], [2, 1, "Klingel"], [3, null, "Lampe prüfen", TASK], [4, 3, "Lampe"]], [[1, 2], [1, 4], [3, 2], [3, 4]]);
  assert.equal([...round.nodes.values()].filter(({ home, entry: { parent } }) => !home && parent === null).length + [...round.nodes.values()].filter(({ home }) => home).length, 4);
  for (const node of round.nodes.values()) assert.ok(pathOf(node).length < 5);
});

test("what stands out is named once, and an ordinary project is left alone", () => {
  const plain = project([[1, null, "Räder"], [2, 1, "Schlösser", NOTE], [3, 1, "Reifen", NOTE], [4, null, "Standorte"], [5, 4, "Bahnhof", NOTE], [6, 4, "Rathaus", NOTE]]);
  assert.deepEqual(said(plain), []);
  // One branch that holds more than another is no fault as long as the rest is not lost beside it.
  assert.deepEqual(said(project([[1, null, "Räder"], ...Array.from({ length: 15 }, (_, at) => [10 + at, 1, `Notiz ${"abcdefghijklmno"[at]}`, NOTE]), [4, null, "Standorte"], [5, 4, "Bahnhof", NOTE], [6, 4, "Rathaus", NOTE]])), []);

  const notes = (from, n, parent, more = NOTE) => Array.from({ length: n }, (_, at) => [from + at, parent, `Eintrag Nummer ${from + at}`, more]);
  assert.deepEqual(said(project([[1, null, "Räder"], [2, 1, "Technik"], [3, 2, "Bremsen"], [4, 3, "Seil", NOTE], [5, 3, "Klotz", NOTE]])), ["chain: 1 2 3"]);
  assert.deepEqual(said(project([[1, null, "Räder"], ...notes(10, WIDE + 1, 1)])), ["wide: 1"]);
  assert.deepEqual(said(project([[1, null, "Räder"], ...notes(10, WIDE, 1), [50, 1, "Längst erledigt", { kind: "task", status: "done" }]])), [], "what is done is not in the way");
  assert.deepEqual(said(project(notes(10, WIDE + 1, null))), ["wide: oben"]);
  const pair = (one, other) => said(project([[1, null, one], [2, 1, "a", NOTE], [3, 1, "b", NOTE], [4, null, other], [5, 4, "c", NOTE], [6, 4, "d", NOTE]]));
  assert.deepEqual([pair("Standorte", "Standorte"), pair("Schlösser für Räder", "Räder und Schlösser"), pair("Werkstatt", "Werkstat"), pair("Standorte", "Räder")], [["alike: 1 4"], ["alike: 1 4"], ["alike: 1 4"], []]);
  for (const [one, other] of [["Station 1", "Station 2"], ["Juni 2026", "Juli 2026"], ["Haus A", "Haus B"], ["Phase II", "Phase III"], ["Import", "Export"], ["Eingang", "Ausgang"]]) assert.deepEqual(pair(one, other), [], `${one} and ${other} differ on purpose`);
  // The same names at each station are an order of their own. Twice side by side they are not.
  const stations = (names) => said(project(names.flatMap((name, at) => [[at + 1, null, name], [10 + at, at + 1, "Technik"], [20 + at, 10 + at, "a", NOTE], [30 + at, 10 + at, "b", NOTE]])));
  assert.deepEqual([stations(["Bahnhof", "Rathaus", "Hafen"]), stations(["Bahnhof", "Rathaus"])], [[], ["alike: 10 11"]]);
  assert.deepEqual(said(project([[1, null, "Räder"], [2, null, "Räder"], [3, null, "Stadt"], [4, 3, "Räder"], ...[1, 2, 4].flatMap((topic) => notes(topic * 100, 2, topic))])), ["alike: 1 2"]);
  assert.deepEqual(pair("Offene Fragen", "Fragen der Stadt"), ["by-kind: 1"], "only a name that says nothing else");
  assert.deepEqual([pair("Belege & Quellen", "Räder"), pair("Ideen", "Räder"), pair("Bugs", "Räder"), pair("Fehler beheben", "Räder"), pair("Später", "Räder"), pair("Dringend", "Räder"), pair("Fehlerkultur", "Räder"), pair("Spätere Nutzung", "Räder")], [...Array(6).fill(["by-kind: 1"]), [], []]);
  assert.deepEqual([pair("Offene Punkte", "Räder"), pair("Zu klären", "Räder"), pair("Punkte", "Räder"), pair("Fragen an den Bezirk", "Räder")], [["by-kind: 1"], ["by-kind: 1"], [], []], "a vague word alone may be the subject");
  assert.deepEqual(said(project([[1, null, "Räder", { kind: "topic", body: " \n" }], [2, 1, "a", NOTE], [3, 1, "b", NOTE], [4, null, "Standorte"], [5, 4, "c", NOTE], [6, null, "Werkstatt"]])), ["no-text: 1", "single: 4", "empty: 6"]);
  // Sources stand apart from what they support. The other way round nobody is to blame.
  const apart = project([[1, null, "Räder"], ...notes(10, 5, 1, TASK), [2, null, "Stadt"], ...notes(20, 5, 2, SOURCE)], Array.from({ length: 5 }, (_, at) => [20 + at, 10 + at, "supports"]));
  assert.deepEqual(said(apart), ["apart: 2"]);
  // Subtopics that leave much over, unless that is little beside what they hold.
  const beside = (direct) => said(project([[1, null, "Räder"], [2, 1, "Schlösser"], [3, 1, "Bremsen"], ...notes(20, 4, 2), ...notes(30, 4, 3), ...notes(40, direct, 1)]));
  assert.deepEqual([beside(3), beside(4)], [[], ["loose: 1"]]);
  assert.deepEqual(said(project([[1, null, "Räder"], [2, 1, "Schlösser"], ...notes(20, 4, 2), ...notes(40, 8, 1)])), [], "a single subtopic is no division");
  // Beside several topics somebody hardly comes across what belongs to none of them. What is done is not looked for, and a linked task is found at its topic.
  const three = [[1, null, "Räder"], [2, null, "Stadt"], [3, null, "Geld"], ...[1, 2, 3].flatMap((topic) => notes(topic * 100, 3, topic))], over = [[4, null, "Halteverbot", TASK], [5, null, "Längst erledigt", { kind: "task", status: "done" }], [6, null, "Miete zahlen", TASK]];
  assert.deepEqual([said(project([...three, ...over], [[6, 3]])), said(project([...three.filter(([id, parent]) => id !== 3 && parent !== 3), ...over]))], [["outside: 4"], []]);
  // Many main topics of very different size. A few may be as they like, and so may a structure nobody has filled yet.
  const mains = (sizes) => said(project(sizes.flatMap((size, at) => [[at + 1, null, ["Räder", "Stadt", "Geld", "Helfer", "Werkstatt", "Presse", "Recht", "Wege", "Feste"][at]], ...notes((at + 1) * 100, size, at + 1)])));
  assert.deepEqual([mains([15, 15, 15, 15, 15, 15, 2, 3]), mains([15, 15, 15, 15, 15, 15, 15, 3]), mains([15, 15, 15, 15, 15, 3, 3]), mains([5, 5, 5, 5, 5, 5, 3, 3])], [["flat: 7 8"], ["flat: 1 2 3 4 5 6 7 8"], [], []]);
  // Two entries are a beginning in a small project. Among many, their topic is one more place to look into.
  assert.deepEqual([mains([15, 2]), mains([15, 15, 15, 2])], [[], ["single: 4"]]);
  assert.deepEqual(said(project([[1, null, "Räder"], [2, null, "Stadt"], [3, null, "Geld"], [4, null, "Helfer"], ...[2, 3, 4].flatMap((topic) => notes(topic * 100, 6, topic)), ...notes(10, 19, 1), [9, 1, "Schlösser"], ...notes(900, 4, 9)])), ["uneven: 1"]);
});

test("a question kept as a note is noticed, whatever language it is in", () => {
  const view = project([[1, null, "Räder"], ...["Wer zahlt die Bügel?", "Offene Frage: Standort am Bahnhof", "Question: who pays", "Der Bezirk zahlt die Bügel"].map((title, at) => [10 + at, 1, title, NOTE]), [20, 1, "Wer hilft beim Aufbau?", TASK], [21, 1, "Wie Bügel gebaut werden?", SOURCE]]);
  assert.deepEqual(said(view), ["asks: 10 11 12"]);
  assert.deepEqual([said(view, touched({ fresh: new Set([13]) })), said(view, touched({ fresh: new Set([11]) }))], [[], ["asks: 11"]], "only the one that was just written");
  assert.deepEqual([said(view, touched({ moved: new Set([10]) })), said(view, touched({ moved: new Set([10, 11, 12, 13, 20]) }))], [[], ["asks: 10 11 12"]], "and what is at hand while much is rearranged");
  assert.match(remarkText(remarksOn(view)[0]), /Wer zahlt die Bügel.*kind=task/s);
});

test("whoever changes something hears only what this has brought about", () => {
  const list = [[1, null, "Räder"], ...Array.from({ length: WIDE + 5 }, (_, at) => [10 + at, 1, `Notiz ${at}`, NOTE]), [2, null, "Fragen"], [3, 2, "Der Bezirk zahlt", NOTE], [4, 2, "Der Verein hilft", NOTE], [5, null, "Leer"]], view = project(list);
  assert.deepEqual(said(view), ["wide: 1", "by-kind: 2", "empty: 5"]);
  assert.deepEqual(said(view, touched({ fresh: new Set([34]) })), [], "it has been wide before");
  assert.deepEqual(said(view, touched({ fresh: new Set(Array.from({ length: 10 }, (_, at) => 25 + at)) })), ["wide: 1"]);
  assert.deepEqual(said(view, touched({ renamed: new Map([[2, "Geld"]]) })), ["by-kind: 2"]);
  assert.deepEqual(said(view, touched({ left: new Map([[5, 3]]) })), ["emptied: 5"]);
  const outside = project([[1, null, "Räder"], [2, null, "Stadt"], [3, null, "Geld"], ...[1, 2, 3].flatMap((topic) => [[topic * 10, topic, "a", NOTE], [topic * 10 + 1, topic, "b", NOTE]]), [4, null, "Halteverbot", TASK], [5, null, "Überblick", NOTE]]);
  assert.deepEqual([said(outside, touched({ fresh: new Set([5]) })), said(outside, touched({ moved: new Set([4]) }))], [[], ["outside: 4"]], "only what this change has taken out of its topic");
  // A division is judged when it is made, not with each note that comes later.
  const divided = project([[1, null, "Räder"], [2, 1, "Schlösser"], [3, 1, "Bremsen"], ...[2, 3, 1].flatMap((topic) => Array.from({ length: 4 }, (_, at) => [topic * 10 + at, topic, `Notiz ${"abcd"[at]}`, NOTE]))]);
  assert.deepEqual([said(divided, touched({ fresh: new Set([13]) })), said(divided, touched({ fresh: new Set([2, 3]) }))], [[], ["loose: 1"]]);
  // One new topic may wait for its text and for more entries. Several are a new outline.
  const fresh = project([[1, null, "Räder", { kind: "topic", body: "" }], [2, 1, "a", NOTE], [3, null, "Stadt", { kind: "topic", body: "" }], [4, 3, "b", NOTE]]);
  assert.deepEqual([said(fresh, touched({ fresh: new Set([1]) })), said(fresh, touched({ fresh: new Set([1, 3]) }))], [[], ["no-text: 1 3", "single: 1 3"]]);
});

test("a topic with another name and other entries is noticed", () => {
  const view = project([[1, null, "Suche"], [2, 1, "a", NOTE], [3, 1, "b", NOTE], [4, null, "Karte"], ...Array.from({ length: 6 }, (_, at) => [10 + at, 4, `Notiz ${"abcdef"[at]}`, NOTE])]), was = new Map([[1, "Fehler beheben"]]);
  assert.deepEqual(said(view, touched({ renamed: was, left: new Map([[1, 6]]) })), ["reused: 1"]);
  // Not if most of it stayed, if little has gone, or if it only holds something else.
  for (const less of [{ renamed: was, left: new Map([[1, 4]]) }, { renamed: was }, { left: new Map([[1, 6]]) }]) assert.deepEqual(said(view, touched(less)), []);
  const [remark] = remarksOn(view, touched({ renamed: was, left: new Map([[1, 6]]) }));
  assert.match(remarkText(remark), /: "Fehler beheben" heißt jetzt "Suche" \(#1\)\. /);
  assert.doesNotMatch(remarkText(remark, { ids: false }), /#1/);
});

test("a large project is shown with less detail, not in part", () => {
  const list = [], text = "Hier steht, was zu dieser Station gehört, wer sie betreut und was dort noch fehlt.";
  for (let main = 1; main <= 12; main++) {
    list.push([main * 10_000, null, `Bereich ${main}`, { kind: "topic", body: text }]);
    for (let sub = 1; sub <= 8; sub++) {
      list.push([main * 10_000 + sub * 100, main * 10_000, `Station ${main}.${sub}`, { kind: "topic", body: text }]);
      for (let n = 1; n <= 50; n++) list.push([main * 10_000 + sub * 100 + n, main * 10_000 + sub * 100, `Beobachtung ${n} an der Station ${main}.${sub} aus dem ersten Jahr`, NOTE]);
    }
  }
  const view = project(list), start = performance.now(), { text: shown, shown: ids } = outlineText(view, { name: "Groß", revision: 3, check: true });
  assert.ok(performance.now() - start < 1000);
  assert.ok(shown.length < 26_000, `${shown.length} characters`);
  for (const [id, , title, more] of list) if (more.kind === "topic") assert.ok(shown.includes(`[#${id}] ${title}`), title);
  assert.match(shown, /Das Projekt ist groß\. .*within=ID/);
  assert.equal(ids.length, new Set(ids).size);
  assert.match(outlineText(view, { name: "Groß", revision: 3, within: 10_100 }).text, /Beobachtung 50 an der Station 1\.1/);
  assert.ok(topicsOnly(view).split("\n").length === 108);
  // Names that are all nearly the same are a list, and comparing each with each would take half a minute.
  const again = performance.now(), names = project(Array.from({ length: 5000 }, (_, at) => [at + 1, null, `Werkstatt${"abcdefghijklmnopqrstuvwxyz"[at % 26]}`]));
  assert.ok(remarksOn(names).length < 50 && performance.now() - again < 3000);
  // Nobody writes more main topics than that, but an import may bring them.
  const flat = outlineText(project(Array.from({ length: 3000 }, (_, at) => [at + 1, null, `Thema ${at + 1}`])), { name: "Flach", revision: 1 });
  assert.ok(flat.text.length < 26_000);
});

test("both the interface and an AI application get a sentence for every remark", () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8"), rules = [...read("src/shared/structure.mjs").matchAll(/\badd\("([a-z-]+)"/g)].map(([, rule]) => rule);
  assert.ok(rules.length > 12);
  // Only right after a change can a topic have a new name for something else.
  for (const file of ["src/web/control/outline.js", "src/server/structure.mjs"]) for (const rule of rules) if (rule !== "reused" || file.includes("server")) assert.match(read(file), new RegExp(`(?:^|[\\s{,])"?${rule}"?: (?:msg)?\\(`, "m"), `${file} says nothing about "${rule}"`);
});

// ── As an AI application gets it ────────────────────────────

let app;
before(async () => { app = await startInstance(ROOT); });
after(() => app.stop());
async function connect(t) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", path.join(ROOT, "bin/astwerk.mjs"), "mcp", "--data", app.dir], stderr: "ignore" }));
  t.after(() => client.close());
  const call = async (name, args = {}) => { const { content, isError } = await client.callTool({ name, arguments: args }); return { isError: !!isError, texts: textsOf(content) }; };
  return { call, async use(name, args) { const { isError, texts } = await call(name, args); assert.ok(!isError, texts[0]); return JSON.parse(texts[0]); } };
}
const TEXT = "Wer länger als eine halbe Stunde fährt, zahlt 1,50 € für jede weitere halbe Stunde.";

test("the outline tells where something belongs without a single note", async (t) => {
  const { use, call } = await connect(t), { id } = await use("create_project", { name: 'Räder "Nord"' });
  const [{ id: bikes }, { id: town }] = await use("add_items", { project: id, items: [{ title: "Räder", kind: "topic", body: "Was zu den Rädern selbst gehört.\n\nZweiter Absatz." }, { title: "Stadt", kind: "topic" }] });
  const [{ id: price }, { id: source }] = await use("add_items", { project: id, items: [{ title: "Preise\nnach einer Stunde", kind: "task", body: TEXT, parent: bikes, new_folder: "Büro" }, { title: "Satzung", kind: "source", url: "https://example.org/satzung", parent: town }] });
  await use("link_items", { from: source, to: price, relation: "supports" });
  const { texts: [plain] } = await call("inspect_project", { project: id, view: "structure" }), { texts: [checked] } = await call("inspect_project", { project: id, view: "structure_check" });
  assert.match(plain, /^# Gliederung von "Räder \\"Nord\\""\nRevision \d+ · 2 Hauptthemen, 0 Unterthemen, 2 Einträge · To-do-Ordner: "Büro"\n/);
  assert.match(plain, new RegExp(`- \\[#${bikes}\\] Räder · Thema, 1 Eintrag — Was zu den Rädern selbst gehört\\.\n  - \\[#${price}\\] Preise nach einer Stunde · Aufgabe\n`));
  assert.match(plain, new RegExp(`\\[#${source}\\] Satzung · Quelle · stützt #${price}\n\n## Verbindungen zwischen Hauptthemen\n- \\[#${bikes}\\] Räder und \\[#${town}\\] Stadt: 1 Verbindung$`));
  assert.doesNotMatch(plain, /1,50 €|Zweiter Absatz|Was beim Zählen/);
  assert.match(checked, new RegExp(`## Was beim Zählen auffällt\n- Ohne Beschreibung: "Stadt" \\(#${town}\\)\\..*\n- Nur ein einziger Eintrag`));
  assert.match(checked, /Das sind Hinweise, keine Fehler\./);
  const { texts: [branch] } = await call("inspect_project", { project: id, view: "structure", within: town });
  assert.match(branch, /^# Gliederung von .*: Stadt\n/);
  assert.doesNotMatch(branch, /- \[#\d+\] Räder · Thema/);
  assert.match((await call("inspect_project", { project: id, view: "structure", within: 999_999 })).texts[0], /nicht gefunden/);
});

test("a preview shows the outline as it would be, and whoever rearranges sees what became of it", async (t) => {
  const { use, call } = await connect(t), { id: project } = await use("create_project", { name: "Umbau" }), add = async (items) => (await use("add_items", { project, items })).map(({ id }) => id);
  const [drawer, town] = await add([{ title: "Fehler beheben", kind: "topic" }, { title: "Stadt", kind: "topic", body: "Was mit der Stadt zu klären ist." }]);
  const tasks = await add(Array.from({ length: 7 }, (_, at) => ({ kind: "task", title: `${["Bremse", "Klingel", "Schloss", "Sattel", "Lampe", "Reifen", "Kette"][at]} reparieren`, body: TEXT, parent: drawer })));
  const change = async (operations, preview) => { const revision = (await use("list_projects")).find(({ id }) => id === project).revision; return (await call("apply_project_changes", { project, expected_revision: revision, preview, operations })).texts; };
  const step = [{ op: "create", ref: "@parts", parent: null, fields: { kind: "topic", title: "Technik", body: "Was am Rad selbst kaputtgehen kann." } }, { op: "move", entries: tasks.slice(0, 6).map((id) => ({ id, parent: "@parts" })) }, { op: "edit", id: drawer, fields: { title: "Suche" } }];
  const shown = (texts, start) => texts.find((text) => text.startsWith(start)), before = shown(await change(step, true), "So sähe die Gliederung danach aus");
  assert.match(before, /- \[neu\] Technik · Thema, 6 Einträge — Was am Rad selbst kaputtgehen kann\./);
  assert.equal((await use("inspect_project", { project, view: "entries" })).items.filter(({ title }) => title === "Technik").length, 0, "nothing is saved");
  const hints = shown(await change(step, true), "Hinweise von Astwerk zu dieser Vorschau");
  assert.match(hints, /: "Fehler beheben" heißt jetzt "Suche"\. /);
  // Divided into subtopics it is still the same topic, whatever it is called.
  const within = [{ ...step[0], parent: drawer }, step[1], step[2]];
  assert.doesNotMatch(shown(await change(within, true), "Hinweise von Astwerk zu dieser Vorschau") ?? "", /heißt jetzt/);

  const saved = await change([step[0], { op: "move", entries: tasks.map((id) => ({ id, parent: "@parts" })) }], false), now = shown(saved, "So sieht die Gliederung jetzt aus");
  assert.match(now, /- \[#\d+\] Technik · Thema, 7 Einträge/);
  assert.match(shown(saved, "Hinweise von Astwerk zu dem, was du gerade gespeichert hast"), new RegExp(`Hier steht nichts mehr, seit du umgeordnet hast: "Fehler beheben" \\(#${drawer}\\)`));
  assert.ok(!saved.some((text) => /Sag der Person zum Schluss|Prüfe sie, bevor du speicherst/.test(text)), "eight steps are no rebuilding");
  // A single step needs no picture of the whole.
  assert.equal(shown(await change([{ op: "move", entries: [{ id: tasks[0], parent: town }] }], false), "So sieht"), undefined);
});

/** A project with a drawer of seven tasks and two notes, and a way to change it. */
async function drawers(t) {
  const { use, call } = await connect(t), { id: project } = await use("create_project", { name: `Auflösen ${Math.random()}` }), add = async (items) => (await use("add_items", { project, items })).map(({ id }) => id);
  // Descriptions sound alike. Without a parent these are main topics all the same.
  const [bugs, bikes, town] = await add(["Fehler beheben", "Räder", "Stadt"].map((title) => ({ title, kind: "topic", body: `Hierher gehört alles, was ${title} betrifft.` })));
  const tasks = await add(["Bremse", "Klingel", "Schloss", "Sattel", "Schild", "Bügel", "Tafel"].map((name) => ({ kind: "task", title: `${name} reparieren`, body: TEXT, parent: bugs }))), notes = await add(["Hafen", "Bahnhof"].map((name) => ({ kind: "note", title: `Wer den ${name} betreut`, body: TEXT, parent: bugs })));
  const change = async (operations, preview = false) => call("apply_project_changes", { project, expected_revision: (await use("list_projects")).find(({ id }) => id === project).revision, preview, operations });
  return { use, change, project, bugs, bikes, town, tasks, notes, titles: async () => (await use("inspect_project", { project, view: "entries" })).items.map(({ title }) => title) };
}
const hintOf = ({ texts }) => texts.find((text) => text.startsWith("Hinweise von Astwerk")) ?? "";

test("a topic goes to the trash with what is in it only if that is said", async (t) => {
  const { change, bugs, bikes, tasks, notes, titles } = await drawers(t), before = await titles(), move = { op: "move", entries: tasks.map((id) => ({ id, parent: bikes })) };
  for (const preview of [true, false]) {
    const { isError, texts: [message] } = await change([move, { op: "trash", id: bugs }], preview);
    assert.ok(isError);
    assert.equal(message, `Unter "Fehler beheben" stehen noch 2 Einträge: "Wer den Hafen betreut" (#${notes[0]}), "Wer den Bahnhof betreut" (#${notes[1]}). Verschiebe zuerst, was bleiben soll. Soll der ganze Ast in den Papierkorb, gib with_content=true an.`);
  }
  assert.deepEqual(await titles(), before, "nothing was changed");
  // In the wrong order it would take along what was to be moved.
  assert.ok((await change([{ op: "trash", id: bugs }, move])).isError);
  assert.ok(!(await change([move, { op: "trash", id: notes[0] }, { op: "move", entries: [{ id: notes[1], parent: bikes }] }, { op: "trash", id: bugs }])).isError);
  assert.deepEqual((await titles()).filter((title) => /Hafen|Bahnhof|Fehler/.test(title)), ["Wer den Bahnhof betreut"]);
  const { isError, texts: [answer] } = await change([{ op: "trash", id: bikes, with_content: true }]);
  assert.ok(!isError);
  assert.equal(JSON.parse(answer).operations[0].count, 9);
});

test("tasks of a dissolved topic keep what its name said about them", async (t) => {
  const { use, change, project, bugs, bikes, town, tasks, notes } = await drawers(t);
  const apart = [{ op: "move", entries: [...tasks.slice(0, 4), notes[0]].map((id) => ({ id, parent: bikes })) }, { op: "move", entries: [...tasks.slice(4), notes[1]].map((id) => ({ id, parent: town })) }], gone = [...apart, { op: "trash", id: bugs }];
  const lost = /Diese Themen gibt es so nicht mehr, .*"Fehler beheben" \(7 Aufgaben\)\. Dass sie zusammengehörten.* Diese Schritte tun das: (.*)/;
  const offered = JSON.parse(`[${lost.exec(hintOf(await change(gone, true)))[1]}]`);
  assert.deepEqual(offered, [{ op: "create_folder", folder: "fehler-beheben", name: "Fehler beheben", container: null }, { op: "add_to_folder", folder: "fehler-beheben", ids: tasks }]);
  assert.match(hintOf(await change([...apart, { op: "edit", id: bugs, fields: { title: "Geld" } }], true)), lost, "with another name it is gone as well");
  for (const [steps, why] of [[apart, "the topic is still there"], [[{ op: "move", entries: [...tasks, ...notes].map((id) => ({ id, parent: bikes })) }, gone.at(-1)], "they are still together"]]) assert.doesNotMatch(hintOf(await change(steps, true)), lost, why);
  // What a task shows by itself needs no folder: that something is still to be found out.
  await change([{ op: "edit", id: bugs, fields: { title: "Offene Fragen" } }]);
  assert.doesNotMatch(hintOf(await change(gone, true)), /Diese Themen gibt es so nicht mehr/);
  await change([{ op: "edit", id: bugs, fields: { title: "Fehler beheben" } }]);

  const named = async (name) => hintOf(await change([{ op: "create_folder", folder: "neu", name, container: null }, { op: "add_to_folder", folder: "neu", ids: tasks }], true));
  assert.match(await named("Offene Fragen"), /Ein To-do-Ordner namens "Offene Fragen" sagt nur, was jede Aufgabe darin schon selbst sagt/);
  assert.doesNotMatch(await named("Fragen an die Stadt"), /To-do-Ordner namens/);

  // What is offered can be sent as it is, and nobody loses the folder a task was in before.
  await use("update_item", { id: tasks[0], expected_revision: (await use("get_item", { id: tasks[0] })).item_revision, new_folder: "Diese Woche" });
  assert.doesNotMatch(hintOf(await change([...gone, ...offered], true)), lost);
  // A folder of this name is used as it is, and an ID that is taken already is not offered for another one.
  const other = JSON.parse(`[${lost.exec(hintOf(await change([...gone, { op: "create_folder", folder: "f-1", name: "fehler beheben", container: null }], true)))[1]}]`), taken = JSON.parse(`[${lost.exec(hintOf(await change([...gone, { op: "create_folder", folder: "fehler-beheben", name: "Anderes", container: null }], true)))[1]}]`);
  assert.deepEqual([other, taken.map(({ op, folder }) => [op, folder])], [[{ op: "add_to_folder", folder: "f-1", ids: tasks }], [["create_folder", "fehler-beheben-2"], ["add_to_folder", "fehler-beheben-2"]]]);
  const saved = await change([...gone, ...offered]);
  assert.ok(!saved.isError, saved.texts[0]);
  assert.doesNotMatch(hintOf(saved), lost);
  const { items, folders } = await use("inspect_project", { project, view: "todos" }), names = (task) => items.find(({ id }) => id === task).folders.map((folder) => folder.name ?? folders.find(({ id }) => id === folder).name).sort();
  assert.deepEqual([names(tasks[0]), names(tasks[6])], [["Diese Woche", "Fehler beheben"], ["Fehler beheben"]]);
  const refused = async (step, reason) => { const { isError, texts: [message] } = await change([step]); assert.ok(isError); assert.match(message, reason); };
  await refused({ op: "add_to_folder", folder: "fehler-beheben", ids: [notes[0]] }, /Nur Aufgaben liegen in einem To-do-Ordner, "Wer den Hafen betreut"/);
  await refused({ op: "add_to_folder", folder: "nirgends", ids: tasks }, /Den To-do-Ordner "nirgends" gibt es nicht\. Lege ihn vorher mit create_folder an\./);
});

test("a rebuilt outline is to be tested before it is saved", async (t) => {
  const { change, bikes, town, tasks, notes } = await drawers(t);
  const steps = [{ op: "create", ref: "@parts", parent: bikes, fields: { kind: "topic", title: "Technik", body: "Was am Rad selbst kaputtgehen kann." } }, { op: "move", entries: [...tasks.slice(0, 4).map((id) => ({ id, parent: "@parts" })), ...tasks.slice(4).map((id) => ({ id, parent: town })), ...notes.map((id) => ({ id, parent: bikes }))] }];
  const { texts } = await change(steps, true);
  assert.ok(texts.some((text) => text.startsWith("<astwerk-hint>\nPrüfe sie, bevor du speicherst, und bessere nach. Lies zuerst nur die Hauptthemen: ")));
  assert.ok(texts.some((text) => /Räder · Thema, 6 Einträge, davon 2 direkt hier — /.test(text)));
  const { texts: saved } = await change(steps);
  assert.ok(saved.some((text) => text.startsWith("<astwerk-hint>\nSag der Person zum Schluss, ")) && !saved.some((text) => text.includes("Prüfe sie, bevor")));
});
