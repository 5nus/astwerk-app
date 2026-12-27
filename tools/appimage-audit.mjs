// Opt-in controls for tools/test-appimage.mjs. Only touch the known
// synthetic files of the fresh profile created by that launcher.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { VERSION } from "../src/server/version.mjs";
import { MIME, paragraph, pdf, relations, word } from "../test/files.mjs";

const upload = (page, id, name, data, mime = "application/octet-stream") => page.evaluate(async ({ path, data, mime }) => {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": mime },
    body: Uint8Array.from(atob(data), c => c.charCodeAt(0)) });
  return [response.status, await response.json()];
}, { path: "/api/projects/" + id + "/files?parent=root&name=" + encodeURIComponent(name), data: data.toString("base64"), mime });

/** Talk to the packaged board over its own astwerk:// bridge. No TCP listener. */
async function mcpReader(page) {
  const protocolVersion = "2025-06-18";
  let session, id = 0;
  const ask = async (method, params = {}, notify = false) => {
    const body = { jsonrpc: "2.0", method, params, ...(!notify && { id: ++id }) };
    const reply = await page.evaluate(async ({ body, session, protocolVersion }) => {
      const response = await fetch("/mcp", { method: "POST", headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        ...(session && { "mcp-session-id": session, "mcp-protocol-version": protocolVersion }),
      }, body: JSON.stringify(body) });
      return { status: response.status, session: response.headers.get("mcp-session-id"), text: await response.text() };
    }, { body, session, protocolVersion });
    assert.equal(reply.status, notify ? 202 : 200, reply.text.slice(0, 256));
    if (notify) return;
    session ??= reply.session;
    const answer = JSON.parse(reply.text);
    assert.equal(answer.id, body.id);
    assert.ok(answer.result, JSON.stringify(answer.error));
    return answer.result;
  };
  await ask("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "Desktop-Test", version: "1" } });
  assert.ok(session);
  await ask("notifications/initialized", {}, true);
  return entry => ask("tools/call", { name: "read_files", arguments: { ids: [entry] } });
}

export async function readerChecks(app, page, api, id, timeout) {
  const [status, entries] = await upload(page, id, "pages.pdf", pdf(Array.from({ length: 500 }, (_, n) => "Sample page " + (n + 1))), MIME.pdf);
  assert.equal(status, 200);
  const [paper] = entries, read = await mcpReader(page);
  const check = async () => {
    const answer = await read(paper.id);
    assert.ok(!answer.isError, answer.content[0].text);
    assert.match(answer.content[1].text, /Sample page 500/);
  };
  if (!timeout) {
    await check();
    console.log("OK", VERSION, "500 PDF-Seiten über /mcp im Paket");
    return;
  }
  // Hold a single work request from this private test app. The actual
  // timeout, response, process cleanup and next reader remain unmodified.
  await app.evaluate(() => {
    const prototype = process.getBuiltinModule("node:child_process").ChildProcess.prototype;
    const spawn = prototype.spawn;
    globalThis.resetReader = () => { prototype.spawn = spawn; delete globalThis.readerTask; delete globalThis.resetReader; };
    prototype.spawn = function (options) {
      const result = spawn.call(this, options);
      if (!options.args.some(arg => arg.endsWith("reader-process.mjs"))) return result;
      prototype.spawn = spawn;
      const send = this.send;
      this.send = function (task, ...rest) {
        if (task?.op !== "extract") return send.call(this, task, ...rest);
        this.send = send;
        globalThis.readerTask = { sha: task.sha, bytes: !!task.bytes };
        return true;
      };
      return result;
    };
  });
  try {
    const started = performance.now(), pending = read(paper.id).then(result => ({ result }), error => ({ error }));
    let task;
    for (let n = 0; n < 300 && !task; n++) {
      await wait(10);
      task = await app.evaluate(() => globalThis.readerTask);
    }
    assert.deepEqual(task, { sha: paper.file, bytes: false });
    const during = performance.now();
    assert.equal((await api("/projects/" + id)).project.id, id);
    const latency = Math.ceil(performance.now() - during);
    assert.ok(latency < 1000, "Board response took " + latency + " ms");
    const { result: failure, error } = await pending, elapsed = Math.round(performance.now() - started);
    if (error) throw error;
    assert.ok(elapsed >= 44_000 && elapsed < 55_000, "Reader deadline took " + elapsed + " ms");
    assert.equal(failure.isError, true);
    assert.equal(failure.structuredContent.error.code, "INVALID_INPUT");
    assert.equal(failure.structuredContent.error.message, failure.content[0].text);
    assert.match(failure.content[0].text, /zu lange zum Lesen/);
    assert.doesNotMatch(JSON.stringify(failure), /Sample page/);
    await check();
    console.log("OK", VERSION, "F03 /mcp", elapsed, "ms bis zum Lesefehler, Board parallel", latency, "ms und erneutes Lesen erfolgreich");
  } finally { await app.evaluate(() => globalThis.resetReader()); }
}

const lines = [91, 128, 501, 4096].map((n, i) => "x".repeat(n) + "🌳" + i);
const markdown = "---\n# Liste\n- eins\nText\n---\nRest";
export async function captures(page, api, id, first) {
  const base = "/projects/" + id, previous = "a".repeat(3300);
  if (first) {
    const text = ["# ", "## ", "- [ ] ", "Entscheidung: "].map((tag, i) => tag + lines[i]).join("\n");
    await api(base + "/capture", { text });
    const editable = await api(base + "/items", { title: "P04", kind: "note", body: "" });
    const edit = (body, expected_revision) => api("/items/" + editable.id, { body, expected_revision }, 200, "PATCH");
    const saved = await edit(previous, editable.item_revision);
    await edit("x", saved.item_revision);
    const [status, [note]] = await upload(page, id, "probe.md", Buffer.from("\ufeff" + markdown, "utf16le"));
    assert.equal(status, 200);
    assert.equal(note.body, markdown);
    const before = await api(base + "/rev");
    for (const invalid of [Buffer.from("für", "latin1"), Buffer.from("a\0b")]) {
      const [code, body] = await upload(page, id, "invalid.txt", invalid);
      assert.equal(code, 415);
      assert.equal(body.code, "INVALID_INPUT");
      assert.match(body.error, /UTF-8/);
    }
    const refused = await api(base + "/items", { title: "Test", kind: "note", body: "a\0b" }, 400);
    assert.equal(refused.code, "INVALID_INPUT");
    assert.match(refused.error, /ungültige Zeichen/);
    assert.deepEqual(await api(base + "/rev"), before);
  }
  const { items } = await api(base);
  for (const text of [...lines, markdown]) assert.equal(items.filter(entry => entry.body.includes(text)).length, 1);
  const edited = items.find(entry => entry.title === "P04");
  assert.equal(edited.body, "x");
  const { timeline } = await api(base + "/history/items/" + edited.id);
  assert.ok(timeline.some(entry => entry.state?.body === previous));
  console.log("OK", VERSION, "F01/F02/P03/P02/F06/P04", first ? "erfasst und abgewiesen" : "nach Neustart vollständig");
}

// F10 and F13 through the actual packaged API and the external reader.
function agreement() {
  const cell = text => `<w:tc>${paragraph(text)}</w:tc>`, row = content => `<w:tr>${content}</w:tr>`;
  const field = content => `<w:sdt><w:sdtPr/><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const table = row(cell("Mieter") + field(cell("Eva Muster")) + cell("Unterschrift")) +
    field(row(cell("Kaltmiete") + cell("1.250 Euro") + cell("x")));
  const box = `<w:p><w:r><mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="wps"><w:drawing><wp:inline>
    <a:graphic><a:graphicData><wps:wsp xmlns:wps="wps"><wps:txbx><w:txbxContent>${paragraph("Achtung Frist 31. März")}</w:txbxContent>
    </wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice></mc:AlternateContent></w:r></w:p>`;
  const footnote = '<w:p><w:r><w:t>Rabatt</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>';
  const formula = '<w:p><m:oMath xmlns:m="m"><m:r><m:t>E=mc</m:t></m:r></m:oMath></w:p>';
  return word(`<w:tbl>${table}</w:tbl>${box}${footnote}${formula}`, {
    "word/footnotes.xml": `<w:footnotes xmlns:w="w"><w:footnote w:id="2">${paragraph("nur bei Zahlung bis Mai")}</w:footnote></w:footnotes>`,
    "word/_rels/document.xml.rels": relations(["f", "footnotes", "footnotes.xml"]),
  });
}
export async function documentChecks(page, api, id, first) {
  if (first) {
    const [status, docs] = await upload(page, id, "Mietvertrag.docx", agreement(), MIME.docx);
    assert.equal(status, 200);
    assert.equal(docs.length, 1);
    const bib = String.raw`@misc{din, author={{DIN}}, year=2018, note={DIN 4109 Schallschutz, Anforderungen}}
      @inproceedings{doe, author={Doe, Jane and others}, title={$\alpha$ decay}, crossref={x}}
      @proceedings{x, title={Proc. of X}, booktitle={Proc. of X}, year=2001}`;
    const [code, records] = await upload(page, id, "lit.bib", Buffer.from(bib), "text/x-bibtex");
    assert.equal(code, 200);
    assert.equal(records.length, 3);
  }
  const { items } = await api("/projects/" + id), doc = items.find(row => row.fileName === "Mietvertrag.docx");
  const model = await api("/items/" + doc.id + "/document"), text = await api("/items/" + doc.id + "/text");
  for (const view of [JSON.stringify(model.blocks), text.text]) {
    for (const part of ["Eva Muster", "1.250 Euro", "Frist 31. März", "nur bei Zahlung bis Mai", "E=mc"])
      assert.equal(view.split(part).length, 2, part);
  }
  assert.equal(model.truncated, true);
  const references = items.filter(item => item.bibliography);
  assert.equal(references.length, 3);
  assert.match(JSON.stringify(references), /DIN 4109 Schallschutz/);
  const paper = references.find(item => item.title.includes("decay")).bibliography;
  assert.equal(paper.issued["date-parts"][0][0], 2001);
  assert.equal(paper["container-title"], "Proc. of X");
  assert.equal(paper.author.length, 1);
  const { content } = await api("/projects/" + id + "/sources/export?format=bibtex");
  assert.ok(content.includes(String.raw`$\alpha$ decay`));
  assert.doesNotMatch(content, /textbackslash|and others/);
  console.log("OK", VERSION, "F10/F13 DOCX, Text und BibTeX", first ? "importiert" : "nach Neustart geprüft");
}

// Damage only the known synthetic attachment inside this run's private home.
export async function damageChecks(home, api, id, document) {
  const expected = pdf(["A packaged PDF reader"]);
  assert.equal(document.file, createHash("sha256").update(expected).digest("hex"));
  const original = path.join(home, "data", "files", document.file), saved = path.join(home, "intact.pdf");
  assert.deepEqual(fs.readFileSync(original), expected);
  const base = "/projects/" + id + "/export";
  fs.renameSync(original, saved);
  try {
    for (const damaged of [false, true]) {
      if (damaged) fs.writeFileSync(original, Buffer.alloc(expected.length), { flag: "wx" });
      const report = await api(base + "/check");
      assert.equal(report.lost.length, 1);
      assert.match(report.lost[0], /probe\.pdf/);
      for (const route of [base, base + "/markdown", "/backups/create"]) {
        const refused = await api(route, route.endsWith("/create") ? {} : null, 409);
        assert.equal(refused.code, "INVALID_INPUT");
        assert.match(refused.error, /probe\.pdf/);
      }
    }
  } finally { fs.renameSync(saved, original); }
  assert.deepEqual((await api(base + "/check")).lost, []);
  assert.deepEqual((await api("/backups/create", {})).damaged, []);
  console.log("OK", VERSION, "X04 fehlende und gleich große beschädigte Anlage, danach intakte Sicherung");
}

export async function largeArchive(home, page, api) {
  const { id } = await api("/projects", { name: "ZIP 76 MiB" });
  const size = 76 * 1024 * 1024, sum = createHash("sha256").update(Buffer.alloc(size, 97)).digest("hex");
  const attachment = await page.evaluate(async ({ id, size }) => {
    const response = await fetch(`/api/projects/${id}/files?name=large.bin`, { method: "POST", body: new Uint8Array(size).fill(97) });
    if (!response.ok) throw new Error(await response.text());
    const [item] = await response.json();
    return item.file;
  }, { id, size });
  assert.equal(attachment, sum);
  const refused = await api("/projects/" + id + "/export", null, 413);
  assert.equal(refused.code, "INVALID_INPUT");
  assert.match(refused.error, /ZIP/);
  const bytes = await page.evaluate(async id => {
    const response = await fetch(`/api/projects/${id}/export/markdown`);
    if (!response.ok || response.headers.get("content-type") !== "application/zip") throw new Error("ZIP export failed");
    window.testArchive = await response.blob();
    return window.testArchive.size;
  }, id);
  assert.ok(bytes > size);
  const send = options => page.evaluate(async options => {
    const response = await fetch("/api/import/markdown?" + new URLSearchParams({ file: "copy.zip", ...options }),
      { method: "POST", body: window.testArchive });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }, options);
  const preview = await send({ preview: "1" });
  assert.equal(preview.restorable, true);
  // The import must supply the original bytes itself. An existing blob with
  // the same name must not make an incomplete archive appear to work.
  const original = path.join(home, "data", "files", sum), saved = path.join(home, "large.bin");
  fs.renameSync(original, saved);
  try {
    const result = await send({ exact: "1", expected: preview.fingerprint });
    assert.ok(!result.incomplete);
    assert.equal(result.projects.length, 1);
    const [copy] = result.projects;
    assert.notEqual(copy.id, id);
    assert.deepEqual((await api("/projects/" + copy.id)).items.map(item => item.file), [sum]);
    assert.equal(createHash("sha256").update(fs.readFileSync(original)).digest("hex"), sum);
  } finally { fs.renameSync(saved, original); }
  await page.evaluate(() => { delete window.testArchive; });
  console.log("OK", VERSION, "X03", bytes, "Byte ZIP, exakte Wiederherstellung mit identischem SHA-256");
}
