// Inputs from a project file are content, never a request for access.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { exportFolder, exportZip, importFolder, importZip, received } from "../src/server/archives.mjs";
import { fromCsl, mergeBibliography, toCsl } from "../src/server/bibliography.mjs";
import { parseBibtex, toBibtex } from "../src/server/bibtex.mjs";
import { attach } from "../src/server/capture.mjs";
import { aiCaller, invoke } from "../src/server/calls.mjs";
import { runCommand } from "../src/server/commands.mjs";
import { exportProject, importProject } from "../src/server/exchange.mjs";
import { addItem } from "../src/server/items.mjs";
import { OPERATIONS } from "../src/server/operations.mjs";
import { createProject, project, projects, updateProject } from "../src/server/projects.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { zipWrite } from "../src/server/zip.mjs";

process.env.ASTWERK_ENV = "test";
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-import-safety-"));
  const db = openWorkspace(path.join(root, "store"));
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const { id } = createProject(db, "Garten");
  addItem(db, id, { title: "Lärche", body: "Kein Zugriff aus Dateien" });
  return { db, id, root, folder: path.join(db.dir, "import-tmp") };
}

test("X06/R02: project files do not authorize any application, including an AI importer", async t => {
  const { db, id } = setup(t);
  const permissions = [];
  for (const aiAccess of ["none", "read", "write"]) {
    updateProject(db, id, { aiAccess });
    const data = exportProject(db, id);
    assert.equal(data.project.aiAccess, aiAccess);
    const copy = importProject(db, { ...data, grant: "test", restoreAccess: true });
    permissions.push(copy.aiAccess);
    await invoke(aiCaller(db), OPERATIONS.find(op => op.name === "manage_project"), { operation: "import", data }, { actor: "Audit" });
    const last = db.get("SELECT id, ai_access FROM projects ORDER BY id DESC LIMIT 1");
    assert.notEqual(last.id, copy.id);
    permissions.push(last.ai_access);
    assert.equal(project(db, id).aiAccess, aiAccess);
    updateProject(db, copy.id, { aiAccess });
    assert.equal(project(db, copy.id).aiAccess, aiAccess, "the owner can choose later");
  }
  assert.deepEqual(permissions, Array(6).fill("none"));
});

test("X06: exact ZIP retains the dates, but cannot open access to a new project", async t => {
  const { db, id, root } = setup(t), file = path.join(root, "copy.zip");
  updateProject(db, id, { aiAccess: "write" });
  const bytes = [];
  for await (const chunk of exportZip(db, id)) bytes.push(chunk);
  fs.writeFileSync(file, Buffer.concat(bytes));
  const { projects: [entry] } = await importZip(db, file, { exact: true });
  const current = project(db, entry.id);
  assert.equal(current.created, project(db, id).created);
  assert.equal(current.aiAccess, "none");
  assert.equal(project(db, id).aiAccess, "write");
});

test("X06: reject contradictory or future dates without adding a partial project", t => {
  const { db, id } = setup(t), data = exportProject(db, id), before = projects(db);
  for (const place of ["project", "item"]) for (const stamp of [
    { created: "2010-01-02T03:04:05.000Z", updated: "2010-01-01T03:04:05.000Z" },
    { created: "2010-01-02T03:04:05.000Z", updated: "9999-12-31T23:59:59.999Z" },
  ]) {
    const changed = structuredClone(data);
    Object.assign(place === "project" ? changed.project : changed.items[0], stamp);
    assert.throws(() => importProject(db, changed), { status: 400 });
    assert.deepEqual(projects(db), before);
  }
});

const zip = name => zipWrite([[name + ".md", "# " + name + "\n\nText"]]);
test("R06/P05: redirected import directory cannot quietly delete a file outside the workspace", async t => {
  const { db, root, folder } = setup(t), target = path.join(root, "elsewhere");
  fs.mkdirSync(target);
  fs.symlinkSync(target, folder, "dir");
  const keep = path.join(target, "other.zip");
  fs.writeFileSync(keep, "keep");
  fs.utimesSync(keep, 0, 0);
  let ran = false;
  await assert.rejects(received(db, Readable.from([zip("Good")]), () => { ran = true; }), { status: 409 });
  assert.equal(ran, false);
  assert.deepEqual(fs.readdirSync(target), ["other.zip"]);
  assert.equal(fs.readFileSync(keep, "utf8"), "keep");
});

test("R06/P05: expired neighboring files do not belong to an import", async t => {
  const { db, folder } = setup(t);
  fs.mkdirSync(folder);
  const keep = path.join(folder, "archived.zip");
  fs.writeFileSync(keep, "keep");
  fs.utimesSync(keep, 0, 0);
  const bytes = zip("Good");
  const result = await received(db, Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]), file => importZip(db, file));
  assert.equal(result.projects.length, 1);
  assert.deepEqual(fs.readdirSync(folder), ["archived.zip"]);
});

test("R06/X04: import uses the original open ZIP even if the filename is reused", async t => {
  const { db, folder } = setup(t);
  const bytes = zip("Intended");
  let replaced;
  async function* source() {
    yield bytes.subarray(0, 30);
    await new Promise(resolve => setImmediate(resolve));
    const [name] = fs.readdirSync(folder);
    if (name) {
      replaced = path.join(folder, name);
      fs.renameSync(replaced, replaced + ".original");
      fs.writeFileSync(replaced, zip("Foreign"));
    }
    yield bytes.subarray(30);
  }
  const { projects: [copy] } = await received(db, Readable.from(source()), file => importZip(db, file));
  assert.equal(db.get("SELECT title FROM items WHERE project_id=?", copy.id).title, "Intended");
  if (replaced) assert.deepEqual(fs.readFileSync(replaced), zip("Foreign"));
});

test("P05/X04: a refused or interrupted ZIP leaves no readable temporary file", async t => {
  const { db, folder, id } = setup(t);
  const bytes = zip("Content");
  let during;
  async function* broken() {
    yield bytes.subarray(0, 20);
    during = fs.readdirSync(folder);
    throw new Error("Stopped");
  }
  await assert.rejects(received(db, Readable.from(broken()), file => importZip(db, file)), { status: 400 });
  assert.deepEqual(during, []);
  await assert.rejects(received(db, Readable.from([bytes.subarray(0, 20)]), file => importZip(db, file)), { status: 415 });
  assert.deepEqual(fs.readdirSync(folder), []);
  assert.deepEqual(projects(db).map(project => project.id), [id]);
});

test("R02: every MCP file import identifies the app, even when the file is named Du", async t => {
  const { db, id } = setup(t), actor = "Audit (MCP)";
  const files = [
    { name: "Du", description: "Kurze Notiz für den Herkunftstest.", mime_type: "text/plain", text: "# Notiz\n\nInhalt" },
    { name: "Astwerk", description: "Leere PDF-Hülle für den Herkunftstest.", mime_type: "application/pdf", text: "%PDF-1.4\n%%EOF" },
    { name: "A.bib", text: "@book{X,title={BibTeX}}" },
    { name: "B.json", text: JSON.stringify([{ type: "book", title: "CSL" }]) },
  ];
  await invoke(aiCaller(db), OPERATIONS.find(op => op.name === "save_files"), { project: id, parent: null, mode: "import", files }, { actor });
  const rows = db.all("SELECT origin, review FROM items WHERE project_id=? AND title <> 'Lärche'", id);
  assert.deepEqual(rows.map(row => [row.origin, row.review]), Array.from({ length: 4 }, () => [actor, 1]));
});

test("F02/P02: MCP file texts reject broken surrogate pairs and NUL before conversion to bytes", async t => {
  const { db, id } = setup(t), before = projects(db);
  for (const text of ["ab\ud800y", "ab\0y"]) {
    for (const mode of ["attachment", "import"]) {
      const arg = { project: id, parent: null, mode, files: [{ name: "test.txt", text }] };
      await assert.rejects(invoke(aiCaller(db), OPERATIONS.find(op => op.name === "save_files"), arg, { actor: "Audit (MCP)" }), { status: 400 });
      assert.deepEqual(projects(db), before);
    }
  }
});

test("X11/M06/E5: reject invalid types without changing the board or leaving an attachment", t => {
  const { db, id } = setup(t), before = projects(db), data = exportProject(db, id), shadow = { toString: "x" };
  const failed = [];
  const rejected = (label, packet) => {
    try { importProject(db, packet); failed.push([label, "accepted"]); }
    catch (error) { if (error.status !== 400 || error.code !== "INVALID_INPUT") failed.push([label, error.message]); }
  };
  for (const [field, value] of Object.entries({ fileName: [], mime: shadow, position: -2, parent: shadow, successor: "1",
    review: "false", body: null, title: shadow, origin: shadow, file: {}, metadata: [{ name: "test", value: "\ud800" }] }))
    rejected(field, { ...data, items: [{ ...data.items[0], [field]: value }] });
  for (const [field, value] of Object.entries({ name: null, archived: "false", aiAccess: shadow, scratchpad: null }))
    rejected("project." + field, { ...data, project: { ...data.project, [field]: value } });
  for (const value of [[], null, false, "text", { bad: shadow }]) rejected("files", { ...data, files: value });
  assert.deepEqual(failed, []);
  assert.deepEqual(projects(db), before);
  assert.deepEqual(fs.readdirSync(path.join(db.dir, "files")), []);
});

test("X11/X04: a ZIP file reference must be a filename", async t => {
  const { db, id, root } = setup(t), before = projects(db), data = exportProject(db, id);
  const digest = "a".repeat(64), file = path.join(root, "bad.zip");
  data.items[0].file = digest;
  data.fileRefs = { [digest]: { toString: "test" } };
  fs.writeFileSync(file, zipWrite([["Note.md", "Text"], ["_Astwerk/copy.astwerk.json", JSON.stringify(data)]]));
  await assert.rejects(importZip(db, file, { exact: true }), { status: 415 });
  assert.deepEqual(projects(db), before);
});

const literature = records => ({ name: "literature.json", bytes: Buffer.from(JSON.stringify(records)) });

test("F13/F01: explicit literature extensions win over text/plain and preserve each record", t => {
  const { db, id } = setup(t);
  const bytes = Buffer.from("@book{a,title={Band}}\n@misc{b,year=2023}");
  for (const name of ["sample.bib", "sample.BIBTEX"]) {
    const refs = attach(db, id, { name, bytes, mime: "text/plain" });
    assert.deepEqual(refs.map(row => row.title), ["Band", "Ohne Titel"]);
    assert.equal(refs[1].bibliography.issued["date-parts"][0][0], 2023);
  }
  const sources = attach(db, id, { ...literature([{ title: "Work", type: "book" }]), mime: "text/plain" });
  assert.equal(sources[0].bibliography.type, "book");
});

test("F13/F01: complete long source fields and names survive CSL and BibTeX", t => {
  const { db, id } = setup(t);
  const abstract = "x".repeat(19999) + "🔎" + "more".repeat(2000), DOI = "10.1000/" + "a".repeat(570);
  const author = Array.from({ length: 510 }, (_, n) => ({ literal: "Name " + n }));
  author[2].literal = "y".repeat(499) + "🧭";
  const record = { type: "book", title: "Many authors", abstract, DOI, author, issued: { literal: "ca. ".repeat(30).trim() } };
  const [book] = attach(db, id, literature([record]));
  assert.equal(book.body, abstract);
  const [out] = toCsl([book]);
  for (const key of ["author", "DOI", "abstract", "issued"]) assert.deepEqual(out[key], record[key], key);
  const [again] = parseBibtex(toBibtex([book]));
  for (const key of ["author", "DOI", "abstract"]) assert.deepEqual(again[key], record[key], key);
});

test("F13/F02/P02: a malformed or oversized reference cancels the entire import", t => {
  const { db, id } = setup(t), first = { type: "book", title: "Collection" };
  const state = () => ({ ...exportProject(db, id), exported: undefined });
  const before = project(db, id), snapshot = state();
  for (const field of [{ title: "a".repeat(499) + "🧭" }, { URL: "https://example.test/" + "a".repeat(1990) }, { note: "x".repeat(100_001) },
    { abstract: "a".repeat(60_000), note: "b".repeat(60_000) }, { author: [{ family: "O\0K" }] },
    { other: { nested: ["bad\ud800"] } }, { issued: { "date-parts": [[2026, { toString: 1 }, 3]] } },
    { type: "not a type" }, { id: { toString: "bad" } }, { "citation-key": { value: "invalid" } }]) {
    assert.throws(() => attach(db, id, literature([first, { ...first, ...field }])), { status: 400 }, Object.keys(field).join(","));
    assert.deepEqual(project(db, id), before);
    assert.deepEqual(state(), snapshot);
  }
  assert.throws(() => attach(db, id, { name: "note.bib", bytes: Buffer.from("@book{item,title={" + "x".repeat(501) + "}}") }), { status: 400 });
  assert.deepEqual(state(), snapshot);
});

test("F13: fields cannot vanish during direct edits or while composing metadata", () => {
  const long = "x".repeat(25_000);
  assert.equal(mergeBibliography(null, { note: long }).note.length, long.length);
  assert.equal(fromCsl({ URL: "ftp://example.test/work" }).bibliography.URL, "ftp://example.test/work");
  assert.throws(() => mergeBibliography(null, { note: "bad\0text" }), { status: 400 });
  assert.throws(() => mergeBibliography(null, { issued: { "date-parts": [[2025, null, 2]] } }), { status: 400 });
});

test("F13: BibLaTeX dates, grouping, math and case protection survive a nested crossref", () => {
  const title = String.raw`eDNA and LaTeX $\frac{\alpha^{2}}{\sqrt{x_1}}$ by NASA`;
  const refs = parseBibtex(String.raw`@inproceedings{talk, title={{eDNA} and {LaTeX} $\frac{\alpha^{2}}{\sqrt{x_1}}$ by {NASA}},crossref={volume}}
    @proceedings{volume, title={Proceedings}, volume={3},crossref={annual}}
    @book{annual,year=2020,date={2020-04-03},location={Ulm},edition={5},issn={1111-2222}}`);
  assert.equal(refs[0].title, title);
  const csl = fromCsl(refs[0]), output = toBibtex([{ id: 1, ...csl }]);
  assert.match(output, /\{eDNA\} and \{LaTeX\}/);
  assert.ok(output.includes(String.raw`$\frac{\alpha^{2}}{\sqrt{x_1}}$`));
  const [again] = parseBibtex(output);
  assert.equal(again.title, title);
  assert.equal(again.issued, "2020-04-03");
  assert.equal(again["publisher-place"], "Ulm");
  assert.equal(again.ISSN, "1111-2222");
  assert.equal(again.edition, "5");
  assert.equal(again.volume, "3");
  assert.equal(again["container-title"], "Proceedings");
});

test("F13: unsupported TeX remains inert in titles, identifiers and URLs", () => {
  const title = String.raw`NASA $\notaword{x}$ and $\sqrt{a}}$ or $\alphaevil$`;
  const output = toBibtex([{ id: 1, title, url: String.raw`https://example.test/\unknown`, bibliography: { DOI: String.raw`10.1000/\unknown` } }]);
  for (const command of [String.raw`\unknown`, String.raw`\notaword`, String.raw`\sqrt`, String.raw`\alphaevil`]) assert.ok(!output.includes(command), command);
});

test("F13: invalid names, scalar values and ambiguous BibTeX fields are rejected before use", () => {
  for (const invalid of [{ author: [{ family: false }] }, { author: [{ given: 12 }] }, { issued: { raw: { bad: "date" } } }, { issue: { toString: false } }])
    assert.throws(() => fromCsl(invalid), { status: 400 });
  assert.throws(() => parseBibtex("@misc{a,title={Title A},TITLE={Title B}}"), { status: 400 });
});

test("R13/R06: a folder import cannot follow a swapped file or silently mix revisions", async t => {
  const { db, root } = setup(t), before = projects(db);
  const outside = path.join(root, "other.md");
  fs.writeFileSync(outside, "# Other\n\nNot selected");
  for (const change of ["file", "link", "parent", "rewrite", "added"]) {
    const source = path.join(root, "folder-" + change), folder = path.join(source, "inside"), file = path.join(folder, "note.md");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, "# One\n\nText");
    fs.utimesSync(folder, 100, 100); // Windows counts time in steps, and nobody imports a folder in the step it was made
    const result = importFolder(db, source);
    if (change === "file") { fs.renameSync(file, file + ".old"); fs.copyFileSync(outside, file); }
    if (change === "link") { fs.unlinkSync(file); fs.symlinkSync(outside, file); }
    if (change === "parent") { fs.renameSync(folder, folder + ".old"); fs.symlinkSync(folder + ".old", folder, "dir"); }
    if (change === "rewrite") { fs.writeFileSync(file, "# Two\n\nText"); fs.utimesSync(file, 100, 100); }
    if (change === "added") fs.writeFileSync(path.join(folder, "new.md"), "# New");
    await assert.rejects(result, { status: 409 }, change);
    assert.deepEqual(projects(db), before);
  }
  assert.equal(fs.readFileSync(outside, "utf8"), "# Other\n\nNot selected");
});

test("R06/R13: local ZIP, folder and attachment aliases do not import outside content", async t => {
  const { db, root } = setup(t), before = projects(db);
  const data = path.join(root, "chosen"), alias = path.join(root, "alias"), outside = path.join(root, "outside.md");
  fs.mkdirSync(data);
  fs.writeFileSync(outside, "# Hidden\nnot selected");
  fs.writeFileSync(path.join(data, "Own.md"), "# Own");
  fs.symlinkSync(data, alias, "dir");
  await assert.rejects(async () => importFolder(db, alias), { status: 409 });
  fs.linkSync(outside, path.join(data, "hardlink.md"));
  await assert.rejects(async () => importFolder(db, data), { status: 409 });
  const original = path.join(root, "ok.zip"), linked = path.join(root, "link.zip");
  fs.writeFileSync(original, zip("From ZIP"));
  fs.symlinkSync(original, linked);
  await assert.rejects(importZip(db, linked), { status: 409 });
  assert.deepEqual(projects(db), before);
  fs.unlinkSync(path.join(data, "hardlink.md"));
  fs.symlinkSync(outside, path.join(data, "symlink.md"));
  const { projects: [created] } = await importFolder(db, data);
  assert.deepEqual(exportProject(db, created.id).items.map(it => it.title), ["Own"]);
  assert.ok(created.skipped.some(line => line.includes("symlink.md")));
});

test("R13/X04: a ZIP replaced after the directory read cannot be reported as imported", async t => {
  const { db, root } = setup(t), before = projects(db), file = path.join(root, "notes.zip");
  fs.writeFileSync(file, zip("First"));
  const replacement = zip("Second"), result = importZip(db, file);
  fs.renameSync(file, file + ".old");
  fs.writeFileSync(file, replacement);
  await assert.rejects(result, { status: 409 });
  assert.deepEqual(projects(db), before);
  assert.deepEqual(fs.readFileSync(file), replacement);
});

test("R06/R13: folder export is private and will not follow a redirected destination", async t => {
  const { db, id, root } = setup(t), outside = path.join(root, "other"), alias = path.join(root, "redirect");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, alias, "dir");
  for (const dest of [alias, path.join(alias, "new")]) {
    assert.throws(() => exportFolder(db, id, dest), { status: 409 });
    assert.deepEqual(fs.readdirSync(outside), []);
  }
  const folder = path.join(root, "own");
  assert.ok(exportFolder(db, id, folder) > 0);
  if (process.platform !== "win32") for (const name of ["", ...fs.readdirSync(folder, { recursive: true })])
    assert.equal(fs.statSync(path.join(folder, name)).mode & 0o077, 0, name);
  const { projects: [created] } = await importFolder(db, folder, { exact: true });
  assert.equal(exportProject(db, created.id).items[0].body, "Kein Zugriff aus Dateien");
  assert.equal(project(db, created.id).aiAccess, "none");
});

test("R13/X04: a competing destination survives even when the CLI ZIP export fails", async t => {
  const { db, id, root } = setup(t), out = path.join(root, "race.zip");
  const create = fs.createWriteStream, sentinel = Buffer.from("independent output");
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  let replaced = false;
  t.mock.method(fs, "createWriteStream", function(place, options) {
    const stream = create(place, options);
    if (path.basename(String(place)) === "race.zip" || options?.fd !== undefined) {
      const compete = () => {
        if (replaced) return;
        replaced = true;
        if (fs.existsSync(out)) fs.renameSync(out, out + ".saved");
        fs.writeFileSync(out, sentinel, { flag: "wx" });
        stream.destroy(Object.assign(new Error("Full"), { code: "ENOSPC" }));
      };
      if (options?.fd !== undefined) queueMicrotask(compete);
      else stream.once("open", compete);
    }
    return stream;
  });
  const result = await runCommand("export-markdown", { data: db.dir, project: String(id), out });
  assert.equal(replaced, true);
  assert.equal(result, 1);
  assert.deepEqual(fs.readFileSync(out), sentinel);
});

test("R13/L01: CLI ZIP paths and project IDs must not redirect an export", async t => {
  const { db, id, root } = setup(t), actual = path.join(root, "destination"), redirect = path.join(root, "redirect");
  fs.mkdirSync(actual);
  fs.symlinkSync(actual, redirect, "dir");
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const run = (dir, project) => runCommand("export-markdown", { data: db.dir, project, out: path.join(dir, "selection.zip") });
  assert.equal(await run(redirect, String(id)), 1);
  assert.equal(await run(actual, id + "e0"), 1);
  assert.deepEqual(fs.readdirSync(actual), []);
  assert.equal(await run(actual, String(id)), 0);
  const bytes = fs.readFileSync(path.join(actual, "selection.zip"));
  assert.equal(await run(actual, String(id)), 1);
  assert.deepEqual(fs.readFileSync(path.join(actual, "selection.zip")), bytes);
  assert.deepEqual(fs.readdirSync(actual), ["selection.zip"]);
});

test("X04/P10: Markdown imports distinguish missing, damaged and recoverable attachments", async t => {
  const { db, id, root } = setup(t), folder = path.join(root, "export"), archive = path.join(root, "import.zip");
  const [entry] = attach(db, id, { name: "Original.csv", bytes: Buffer.from("a,b\n1,2") });
  exportFolder(db, id, folder);
  const names = fs.readdirSync(folder, { recursive: true }).filter(name => fs.statSync(path.join(folder, name)).isFile());
  const file = names.find(name => name.endsWith(".csv"));
  for (const change of ["missing", "damaged", "empty", "wrong path"]) {
    const before = projects(db);
    const files = names.filter(name => name !== file).map(name => [name, fs.readFileSync(path.join(folder, name))]);
    if (change !== "missing") files.push([change === "wrong path" ? "other/Original.csv" : file, change === "empty" ? "" : "a,b\n3,4"]);
    fs.writeFileSync(archive, zipWrite(files));
    const preview = await importZip(db, archive, { preview: true });
    assert.equal(preview.incomplete, true, change);
    assert.ok(preview.confirmation);
    assert.match(preview.projects[0].damaged.join(" "), /Original\.csv/);
    assert.equal(preview.restorable, true);
    for (const options of [{}, { confirmation: "wrong" }])
      await assert.rejects(importZip(db, archive, options), { status: 409 });
    assert.deepEqual(projects(db), before);
    const { projects: [copy], incomplete } = await importZip(db, archive, { exact: true });
    assert.ok(!incomplete);
    assert.equal(exportProject(db, copy.id).items.find(it => it.file).file, entry.file);
    const partial = await importZip(db, archive, { confirmation: preview.confirmation });
    assert.equal(partial.incomplete, true);
    const restored = exportProject(db, partial.projects[0].id);
    assert.ok(!restored.items.find(it => it.title === entry.title).file);
    assert.equal(restored.project.aiAccess, "none");
  }
});

test("X04/P10: an already partial archive requires informed recovery and never reports an intact import", async t => {
  const { db, root } = setup(t), file = path.join(root, "incomplete.zip"), before = projects(db);
  fs.writeFileSync(file, zipWrite([["Main.md", "Text"], ["_Astwerk/Projekt.md", "Intro"], ["_Astwerk/FEHLENDE-DATEIEN.txt", "#2 Original.pdf (hash)"]]));
  await assert.rejects(importZip(db, file), { status: 409 });
  assert.deepEqual(projects(db), before);
  const output = [];
  t.mock.method(console, "error", line => output.push(line));
  t.mock.method(console, "log", line => output.push(line));
  assert.equal(await runCommand("import-markdown", { data: db.dir, from: file }), 1);
  assert.deepEqual(projects(db), before);
  assert.equal(await runCommand("import-markdown", { data: db.dir, from: file, "allow-damaged": true }), 1);
  assert.equal(projects(db).length, before.length + 1);
  assert.match(output.join(" "), /Unvollständig.*Original.pdf/);
});

test("X04: a Markdown-only export can round-trip legitimate links to attachments without a second copy", async t => {
  const { db, id, root } = setup(t), folder = path.join(root, "export");
  const [entry] = attach(db, id, { name: "Input.csv", bytes: Buffer.from("a,b\n1,2") });
  exportFolder(db, id, folder);
  for (const name of fs.readdirSync(path.join(folder, "_Astwerk"))) if (name.endsWith(".astwerk.json")) fs.unlinkSync(path.join(folder, "_Astwerk", name));
  const result = await importFolder(db, folder);
  assert.ok(!result.incomplete);
  assert.equal(exportProject(db, result.projects[0].id).items.find(it => it.file).file, entry.file);
});

test("X04/P10: old Markdown exports can still check an attachment against an intact embedded copy", async t => {
  const { db, id, root } = setup(t), folder = path.join(root, "legacy");
  attach(db, id, { name: "Original.csv", bytes: Buffer.from("a,b\n1,2") });
  exportFolder(db, id, folder);
  const note = path.join(folder, "Original.md");
  fs.writeFileSync(note, fs.readFileSync(note, "utf8").replace(/^astwerk_file_sha256: .*\n/m, "") + "\nUser text");
  const { projects: [created] } = await importFolder(db, folder);
  assert.match(exportProject(db, created.id).items.find(it => it.file).body, /User text/);
  const before = projects(db);
  fs.writeFileSync(path.join(folder, "Anhänge", "Original.csv"), "a,b\n2,3");
  await assert.rejects(importFolder(db, folder), { status: 409 });
  assert.deepEqual(projects(db), before);
});
