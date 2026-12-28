// Preservation at title, encoding, block and reference boundaries.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { importZip } from "../src/server/archives.mjs";
import { importProject } from "../src/server/exchange.mjs";
import { addItem } from "../src/server/items.mjs";
import { zipWrite } from "../src/server/zip.mjs";
import { mapMentions, remapMentions } from "../src/shared/references.mjs";
import { markdown } from "../src/web/core/markdown.js";
import { attach, capture, projectFromAnswer, saveFile } from "../src/server/capture.mjs";
import { guessKind, splitAnswer, splitCapture } from "../src/server/classify.mjs";
import { opening, rankItems } from "../src/shared/search.mjs";
import { plain } from "../src/web/core/text.js";
import { openWorkspace } from "../src/server/workspace.mjs";
import { applyChanges } from "../src/server/changes.mjs";
import { project, createProject } from "../src/server/projects.mjs";
import { addTemporary, keepTemporary } from "../src/server/temporary.mjs";
import { vaultFiles, bodyHash } from "../src/server/vault.mjs";
import { APPENDIX, noteFields } from "../src/server/notes.mjs";
import { exportProject } from "../src/server/exchange.mjs";
import { readVault } from "../src/server/vault-import.mjs";
import { verify } from "../src/server/timeline.mjs";

process.env.ASTWERK_ENV = "test";
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-boundaries-")), db = openWorkspace(dir);
  const { id } = createProject(db, "Garten");
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, id };
}
function reopened(db, fn) {
  const reader = openWorkspace(db.dir);
  try { return fn(reader); }
  finally { reader.close(); }
}
const vault = entries => readVault(Object.entries(entries).map(([path, text]) => {
  const bytes = Buffer.from(text);
  return { path, size: bytes.length, read: () => bytes };
}));

test("F01/F14/M6: headings and temporary entries keep whole graphemes and their complete body", t => {
  const { db, id } = setup(t);
  const cases = [];
  for (const symbol of ["🌳", "e\u0301", "👩‍🔬"]) {
    const prefix = "A".repeat(89), body = prefix + symbol + " Rest";
    const [called] = capture(db, id, "# " + body);
    cases.push([called.id, prefix + " …", body]);
    const line = "B".repeat(78) + symbol + " Inhalt";
    const temp = addTemporary(db, id, { body: line });
    const kept = keepTemporary(db, id, temp.id, {}, temp.revision);
    cases.push([kept.id, "B".repeat(78) + "…", line]);
  }
  reopened(db, reader => {
    for (const [entry, expected, body] of cases) {
      const row = reader.get("SELECT title,body FROM items WHERE id=?", entry);
      assert.deepEqual([row.title, row.body], [expected, body]);
    }
    assert.deepEqual(verify(reader, id), []);
  });
});

test("F01: a long Markdown heading and title property remain in single note and folder imports", async t => {
  const { db, id } = setup(t), title = "A".repeat(499) + "🌳".repeat(200), name = "Lang.md";
  for (const text of ["# " + title + "\n\nInhalt", "---\ntitle: " + title + "\n---\nInhalt"]) {
    const [item] = attach(db, id, { name, bytes: Buffer.from(text) });
    assert.ok(item.title.length <= 500 && !item.title.includes("�"));
    assert.ok(item.body.includes(title) && item.body.includes("Inhalt"));
    const { data } = await vault({ [name]: text });
    assert.ok(data.items[0].body.includes(title));
    assert.ok(data.items[0].title.isWellFormed());
  }
  reopened(db, reader => assert.equal(reader.get("SELECT count(*) AS n FROM items WHERE instr(body,?) > 0", title).n, 2));
});

test("F01/F06: keeping a temporary note with a chosen title preserves the original metadata title", t => {
  const { db, id } = setup(t), title = "Original";
  const temporary = addTemporary(db, id, { title: "Gewählt", file: { name: "test.md", bytes: Buffer.from("---\ntitle: " + title + "\n---\nText") } });
  const result = keepTemporary(db, id, temporary.id, {}, temporary.revision);
  assert.equal(result.title, "Gewählt");
  assert.ok(result.body.includes(title));
  assert.ok(result.body.includes("Text"));
});

test("F02/P03/P02: Markdown archive metadata, notes and scratchpad never guess or truncate invalid text", async () => {
  for (const bytes of [Buffer.from("f\xfcr", "latin1"), Buffer.from("links\0rechts")]) {
    for (const name of ["notiz.md", "_Astwerk/Kritzelblock.md", "_Astwerk/Vision.md", "_Astwerk/Projekt.md"])
      await assert.rejects(vault({ "ok.md": "OK", [name]: bytes }), { status: 415 });
  }
  for (const endian of ["le", "be"]) {
    const bytes = Buffer.from("\uFEFFFür 🌳", "utf16le");
    if (endian === "be") bytes.swap16();
    const { data } = await vault({ "Datei.md": bytes, "_Astwerk/Kritzelblock.md": bytes });
    assert.equal(data.items[0].body, "Für 🌳");
    assert.equal(data.project.scratchpad, "Für 🌳");
  }
});

test("F14: literal fences only close on their own matching line in both capture paths", t => {
  const { db, id } = setup(t);
  for (const text of [
    "Einführung\n````js\n```\n# inside\n- [ ] sample\n````",
    "Einführung\n~~~md\n```\n# inside\n- [ ] sample\n~~~",
    "Einführung\n```md\n```still open\n# inside\n- [ ] sample\n```",
    "Einführung\n```md\n**inside**\n- [ ] sample\n```",
  ]) {
    assert.equal(splitCapture(text).length, 1, text);
    assert.equal(splitAnswer(text).branches.length, 0, text);
    const project = projectFromAnswer(db, text, { name: "Code" });
    assert.ok(db.get("SELECT body FROM items WHERE project_id=?", project.id).body.includes("- [ ] sample"));
    assert.equal(capture(db, id, text).length, 1);
  }
});

test("F06: a literal export marker, unknown properties and unsupported title syntax keep their contents", async t => {
  const { db, id } = setup(t), name = "Beispiel.md";
  for (const [source, expected] of [
    ["Vorher\n\n%% astwerk: ab hier vom Export ergänzt %%\nNachher", "Nachher"],
    ["---\ntitle: |\n  Nicht vergessen\n---\nText", "Nicht vergessen"],
    ["---\nastwerk_benutzerfeld: Sichtbar\n---\nText", "Sichtbar"],
    ["---\n  Erste Zeile: Inhalt\ntitle: Titel\n---\nText", "Erste Zeile"],
    ["---\ntitle: Alt\ntitle: Neu\n---\nText", "Alt"],
  ]) {
    const [item] = attach(db, id, { name, bytes: Buffer.from(source) });
    assert.ok(item.body.includes(expected), source);
    const { data } = await vault({ [name]: source });
    assert.ok(data.items[0].body.includes(expected), source);
  }
});

test("F01/F14: large numbers of heading markers and property fences avoid argument overflows", async () => {
  const text = "# A\n".repeat(132000);
  assert.equal(splitAnswer(text).branches.length, 132000);
  const props = "` ".repeat(132000);
  const { data } = await vault({ "a.md": "---\nextra: " + props + "\n---\nText" });
  assert.ok(data.items[0].body.includes(props));
});

test("F01/F14: syntax-like text that begins a capture remains complete", () => {
  const text = "```md\n# example\n- [ ] sample\n```";
  assert.equal(splitCapture(text)[0].body, text);
  assert.equal(splitAnswer(text).intro[0].body, text);
});

test("E4: crossing the final body limit after remapping rolls the entire import back", t => {
  const { db, id } = setup(t);
  for (let n = 0; n < 9; n++) addItem(db, id, { title: "Alt " + n });
  const doc = body => ({ format: "astwerk", version: 1, project: { name: "Kopie" }, items: [{ id: 1, title: "Neu", body }], links: [] });
  const count = () => ["projects", "items", "history_versions", "history_events"].map(table => db.get("SELECT count(*) AS n FROM " + table).n);
  const old = count();
  for (const body of ["[[#1]]".repeat(166666) + "ABCD", "[[#1]]" + "x".repeat(999994), "[[#4]]" + "x".repeat(999994)]) {
    assert.equal(body.length, 1000000);
    assert.throws(() => importProject(db, doc(body)), { status: 400, message: "Text ist zu lang" });
    assert.deepEqual(count(), old);
  }
  const created = importProject(db, doc("[[#1]]" + "x".repeat(999993)));
  const after = db.get("SELECT id,body FROM items WHERE project_id=?", created.id);
  assert.equal(after.id, 10);
  assert.equal(after.body.length, 1000000);
  assert.ok(after.body.startsWith("[[#10]]"));
  assert.deepEqual(verify(db, created.id), []);
});

test("E2/E4: oversized later project rolls back an exact ZIP, including the first project", async t => {
  const { db, id } = setup(t);
  for (let n = 0; n < 9; n++) addItem(db, id, { title: "Already here " + n });
  const zip = path.join(db.dir, "both.zip");
  const pair = body => ["A", "B"].flatMap((name, i) => [
    [name + "/_Astwerk/Projekt.md", "Project " + name],
    [name + "/_Astwerk/copy.astwerk.json", JSON.stringify({ format: "astwerk", version: 1, project: { name }, links: [],
      items: [{ id: i + 1, title: name, body: i === 0 ? "![[#2#Absatz]]" : body }] })],
  ]);
  fs.writeFileSync(zip, zipWrite(pair("[[#1]]" + "x".repeat(999994))));
  await assert.rejects(importZip(db, zip, { exact: true }), { status: 400, message: "Text ist zu lang" });
  assert.equal(db.get("SELECT count(*) n FROM projects").n, 1);
  assert.equal(db.get("SELECT count(*) n FROM items").n, 9);
  fs.writeFileSync(zip, zipWrite(pair("[[#1]]" + "x".repeat(999993))));
  const { projects } = await importZip(db, zip, { exact: true });
  reopened(db, reader => {
    const [a, b] = reader.all("SELECT body FROM items WHERE id >= 10 ORDER BY id");
    assert.equal(a.body, "![[#11#Absatz]]");
    assert.ok(b.body.startsWith("[[#10]]"));
    assert.equal(b.body.length, 1000000);
    for (const { id } of projects) assert.deepEqual(verify(reader, id), []);
  });
});

test("F16/E2: every active reference is remapped, including long anchors, escapes and interrupted quotes", () => {
  const ids = new Map([[1, 21]]);
  const link = "[[#1]]", long = "![[#1#" + "Z".repeat(800) + "]]";
  for (const active of [link, long, "\\\\" + link, "\\`" + link + "`", "> ```\n> Beispiel\n\n" + link, "     ```\n" + link, "```\n   ```\n" + link]) {
    const mapped = remapMentions(active, ids);
    const targets = [];
    markdown(mapped, { lookup: id => { targets.push(id); return { title: "Ziel" }; } });
    assert.deepEqual(targets, [21], active);
    assert.equal(mapped, active.replace("#1", "#21"));
  }
  for (const literal of ["\\" + link, "`" + link + "`", "``" + link + "``", "> ```\n> " + link + "\n> ```",
    "```md\n```not-closed\n" + link + "\n```", "~~~\n    ~~~\n" + link + "\n~~~", "```\n> ```\n" + link]) {
    const targets = [];
    markdown(literal, { lookup: id => { targets.push(id); return { title: "Ziel" }; } });
    assert.deepEqual(targets, [], literal);
    assert.equal(remapMentions(literal, ids), literal);
  }
});

test("F16: Markdown imports ignore references inside inline and fenced code", async () => {
  const body = "Here: ``[[B]]``\n\n~~~md\n~~~x\n[[B]]\n~~~\n[[C]]";
  const { data } = await vault({ "A.md": body, "B.md": "B", "C.md": "C" });
  const titles = new Map(data.items.map(item => [item.id, item.title]));
  assert.deepEqual(data.links.map(({ from, to }) => [titles.get(from), titles.get(to)]), [["A", "C"]]);
});

test("E4: copying a subtree also checks the final text length", t => {
  const { db, id } = setup(t), body = "[[#1]]".repeat(165000), source = addItem(db, id, { title: "Alt", body });
  for (let n = 0; n < 8; n++) addItem(db, id, { title: "More " + n });
  const rev = project(db, id).rev;
  const copy = preview => applyChanges(db, id, { expected_revision: rev, operations: [{ op: "copy", id: source.id, parent: null, mode: "subtree" }], preview }, { actor: "Test" });
  for (const action of [() => copy(true), () => copy(false)]) {
    assert.throws(action, { status: 400, message: "Text ist zu lang" });
    assert.equal(project(db, id).rev, rev);
    assert.equal(db.get("SELECT count(*) n FROM projects").n, 1);
    assert.equal(db.get("SELECT count(*) n FROM items").n, 9);
  }
  assert.deepEqual(verify(db, id), []);
});

test("F16: line endings and inline positions agree with the rendered Markdown", () => {
  for (const newline of ["\n", "\r", "\r\n"]) {
    const source = ["> ```", "> [[#1]]", "> ```", "", "Vor `[[#1]]` [[#1]]"].join(newline), ids = [];
    const result = mapMentions(source, (id, _, at) => { ids.push([id, at]); return "[[#2]]"; });
    assert.deepEqual(ids, [[1, source.lastIndexOf("[[#1]]")]]);
    assert.equal(result, source.slice(0, -6) + "[[#2]]");
  }
});

test("F16: only an odd number of backslashes escapes an opening code span", () => {
  for (let count = 0; count <= 4; count++) {
    const source = "\\".repeat(count) + "`[[#1]]`";
    const result = remapMentions(source, new Map([[1, 21]]));
    const targets = [];
    markdown(result, { lookup: id => { targets.push(id); return { title: "Test" }; } });
    assert.equal(result, count % 2 ? source.replace("#1", "#21") : source);
    assert.deepEqual(targets, count % 2 ? [21] : []);
  }
});

test("F06: text after old and edited export appendices remains in individual and folder imports", async t => {
  const { db, id } = setup(t), target = addItem(db, id, { title: "Target" });
  const body = "Original [#" + target.id + "]", extra = "\n\nAfter export, keep this line.";
  addItem(db, id, { title: "Original", body });
  const raw = [...vaultFiles(exportProject(db, id))].find(file => file.path === "Original.md").bytes.toString();
  assert.ok(raw.includes(APPENDIX));
  assert.equal(noteFields(raw, "Original.md").body, body);
  const old = raw.replace(/^astwerk_appendix: .*\n/m, "");
  assert.equal(noteFields(old, "Original.md").body, body);
  for (const text of [raw + extra, old + extra, "---\nastwerk_id: 17\nastwerk_body: " + bodyHash(body) + "\n---\n" + body + "\n\n" + APPENDIX + extra]) {
    const [item] = attach(db, id, { name: "test.md", bytes: Buffer.from(text) });
    assert.ok(item.body.includes(extra), "single");
    const { data } = await vault({ "Original.md": text });
    assert.ok(data.items[0].body.includes(extra), "folder");
  }
});

test("F06/F13: unreadable or misplaced source details and comments stay recoverable from the note", async t => {
  const { db, id } = setup(t);
  for (const line of ['astwerk_metadata: "not JSON"', 'astwerk_bibliography: "not JSON"', 'astwerk_status: impossible', 'astwerk_certainty: maybe',
    'astwerk_kind: unrecognized', 'astwerk_origin: ' + "x".repeat(220), 'title: Name\n# A comment on my title', 'title: Title\n  Not a field']) {
    const text = "---\n" + line + "\n---\nContent";
    const [item] = attach(db, id, { name: "Test.md", bytes: Buffer.from(text) });
    assert.ok(item.body.includes(line), "single " + line);
    const { data } = await vault({ "Note.md": text });
    assert.ok(data.items[0].body.includes(line), "folder " + line);
  }
});

test("F02/F01: attachment names stay intact at the old 200-unit boundary including joined emoji", async t => {
  const { db, id } = setup(t);
  for (const symbol of ["🍋", "👩‍🔬", "e\u0301"]) {
    const name = "a".repeat(4) + symbol + "b".repeat(195) + ".csv", bytes = Buffer.from("a,b\n1,2");
    const saved = saveFile(db, id, { name, bytes }, { limit: 500 });
    assert.equal(saved.fileName, name);
    const [uploaded] = attach(db, id, { name, bytes });
    assert.equal(uploaded.fileName, name);
    const temp = addTemporary(db, id, { file: { name, bytes } });
    assert.equal(keepTemporary(db, id, temp.id, {}, temp.revision).fileName, name);
    const copy = importProject(db, exportProject(db, id));
    assert.equal(exportProject(db, copy.id).items.at(-1).fileName, name);
  }
  reopened(db, reader => assert.ok(reader.all("SELECT file_name FROM items").every(row => !row.file_name.includes("�"))));
});

test("X01/F02: importing a duplicate long project name does not split a grapheme", async t => {
  const { db } = setup(t), name = "z".repeat(189) + "🔎" + "test";
  createProject(db, name);
  const file = path.join(db.dir, "duplicate.zip");
  fs.writeFileSync(file, zipWrite([["note.md", "# Note"]]));
  const { projects: [created] } = await importZip(db, file, { name });
  assert.equal(created.name, name + " (2)");
  assert.equal(created.name, project(db, created.id).name);
});

test("F04: unmatched link labels and spaces in a destination do not stall the preview", () => {
  const opening = "[".repeat(8000), spaces = " ".repeat(8000);
  const links = '[a[b](https://example.invalid/a(b) "title") ![picture](<https://example.invalid/c>) [no](javascript:alert(1))';
  const start = performance.now();
  const rendered = String(markdown((opening + "\n").repeat(48) + ("[a](" + spaces + "<unclosed\n").repeat(8) + links));
  const elapsed = performance.now() - start;
  assert.ok(rendered.includes(opening));
  assert.ok(rendered.includes(spaces));
  assert.match(rendered, /href="https:\/\/example\.invalid\/a\(b\)"[^>]*>a\[b<\/a>/);
  assert.match(rendered, /href="https:\/\/example\.invalid\/c"[^>]*>picture<\/a>/);
  assert.doesNotMatch(rendered, /href="javascript:/);
  assert.ok(elapsed < 450, `preview stalled for ${Math.round(elapsed)} ms`);
});

test("F04/X10: search result passages and openings handle incomplete links and long words", () => {
  const slow = [];
  function check(name, run) {
    const start = performance.now();
    run();
    const ms = performance.now() - start;
    if (ms > 200) slow.push([name, Math.round(ms)]);
  }
  check("heading", () => assert.ok(splitCapture("# A" + " ".repeat(100_000) + "B")[0].body.endsWith("B")));
  check("classification", () => assert.equal(guessKind("Stand", "wir haben ".repeat(18_000)), "note"));
  check("task", () => assert.equal(guessKind("Aufgabe: Stand", "wir haben ".repeat(18_000)), "task"));
  const item = { id: 1, title: "Treffer", body: "zebra " + "[".repeat(32_000) };
  const [hit] = rankItems([item], { query: "zebra" }).results;
  check("snippet", () => assert.match(hit.describe().excerpt, /zebra/));
  check("passage", () => assert.match(hit.describe({ size: 160 }).excerpt, /zebra/));
  check("word", () => assert.ok(opening("z".repeat(32_000)).startsWith("zzz")));
  check("punctuation", () => assert.ok(opening("z" + "!".repeat(32_000)).startsWith("z!")));
  const unfinished = "[link](missing ".repeat(5_000) + "text";
  check("unfinished targets", () => assert.ok(plain(unfinished).endsWith("text")));
  assert.deepEqual(slow, []);
});

test("F04: sentence and link boundaries preserve the visible words in a result", () => {
  assert.equal(opening("Am 12. April geht es los. Der Rest folgt.", 26), "Am 12. April geht es los.");
  assert.equal(opening("Ein langer Satz... Zweiter Satz mit mehr Text.", 20), "Ein langer Satz...");
  assert.equal(opening("Was ist das?! Antworten gibt es hier.", 20), "Was ist das?!");
  assert.equal(opening("Ein [Bild](https://example.invalid/a]b) und ![Alt](b)."), "Ein Bild und Alt.");
  assert.equal(plain("Ein [Bild](https://example.invalid/a]b) und ![Alt](b)."), "Ein Bild und Alt.");
});

test("quoted words guide excerpts and long pasted phrases stay literal", () => {
  const item = { id: 1, title: "Test", kind: "note", parent: null,
    body: "Rote Ampeln sind häufig. " + "Haus und Hof. ".repeat(35) + "Die rote Ampel steht." };
  const [hit] = rankItems([item], { query: '"Rote Ampel"' }).results;
  for (const size of [0, 104, 176]) assert.match(hit.describe({ size }).excerpt, /rote Ampel steht/);
  assert.equal(rankItems([item], { query: '"' + "a".repeat(33000) + '"' }).total, 0);
  assert.equal(rankItems([{ ...item, body: "𐐀rote Ampel𐐀" }], { query: '"rote Ampel"' }).total, 0);
  const items = Array.from({ length: 501 }, (_, id) => ({ ...item, id: id + 1, body: "" }));
  assert.equal(rankItems(items, { query: "Test", limit: Infinity }).results.length, items.length);
});
