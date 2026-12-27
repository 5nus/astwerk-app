// Real files and the real preview worker, including changes while a sheet is open.
import assert from "node:assert/strict";
import test from "node:test";
import { MIME, paragraph, pdf, png, presentation, textBox, word, workbook } from "../files.mjs";
import { astwerk, until } from "./page.mjs";

async function desk(t, options) {
  const app = await astwerk(t, options), { base, project, page } = app;
  const add = async (ext, body) => {
    const reply = await fetch(`${base}/api/projects/${project}/files?name=work.${ext}`, { method: "POST", headers: { "Content-Type": MIME[ext] }, body });
    assert.equal(reply.status, 200);
    return (await reply.json())[0];
  };
  const show = async ({ id }) => {
    await page.evaluate(async (id) => (await import("/parts.js")).openItem(id), id);
    await page.locator(`#editor[data-id="${id}"] .viewer`).waitFor();
  };
  return { ...app, add, show, viewer: page.locator("#editor .viewer") };
}

test("a PDF keeps the page across zoom, search and a saved passage, and ignores a late search result", async (t) => {
  const { page, open, add, show, viewer, items } = await desk(t);
  const report = await add("pdf", pdf(["First page", "Roots hold the tree", "Last page"]));
  await open("dashboard");
  await show(report);
  await viewer.locator(".vw-page.loaded").first().waitFor();
  await viewer.locator("[data-vw=find]").click();
  const field = viewer.locator(".vw-find input"), number = viewer.locator(".vw-number");
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/search?q=First", async (route) => { const result = await route.fetch(); await gate; await route.fulfill({ response: result }); });
  const slow = page.waitForRequest("**/search?q=First");
  await field.fill("First");
  await slow;
  await field.fill("Roots");
  const second = viewer.locator('[data-page="2"]');
  await second.locator(".vw-mark").waitFor();
  const replied = page.waitForResponse("**/search?q=First");
  release();
  await replied;
  await field.press("Escape");
  assert.equal(await viewer.locator(".vw-mark").count(), 0);
  assert.equal(await number.inputValue(), "2");
  await viewer.locator("[data-vw=wide]").click();
  await viewer.locator("[data-vw=in]").click();
  await page.keyboard.press("Escape");
  assert.equal(await number.inputValue(), "2");
  await second.locator(".vw-text span").first().evaluate((el) => {
    getSelection().selectAllChildren(el);
    el.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
  });
  await viewer.locator(".vw-quote").click();
  await page.fill("#ps-comment", "From the field");
  await page.click('#dialog [value="go"]');
  await second.locator(".vw-note-mark").first().waitFor();
  const note = (await items()).find(({ title }) => title === "From the field");
  assert.ok(note.body.includes(`astwerk:pdf/${report.file}#page=2`));
  await viewer.locator("[data-vw=notes]").click();
  await viewer.locator(".vw-passage-jump").click();
  await second.locator(".vw-note-mark.flash").first().waitFor();
  await page.evaluate(async (id) => (await import("/parts.js")).openItem(id), note.id);
  await page.locator("#ed-doc .md-passage").click();
  await until(async () => await number.inputValue() === "2");
});

test("a PDF passage can be retried after rejection but not after a confirmed save", async t => {
  const { page, open, add, show, viewer, items, project } = await desk(t, { context: { serviceWorkers: "block" } });
  const report = await add("pdf", pdf(["Roots hold the tree"]));
  await open("dashboard");
  await show(report);
  await viewer.locator(".vw-text span").first().evaluate(el => {
    getSelection().selectAllChildren(el);
    el.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", bubbles: true }));
  });
  await viewer.locator(".vw-quote").click();
  await page.fill("#ps-comment", "Field observation");
  const save = page.locator('#dialog [value="go"]');
  await page.route(`**/api/projects/${project}/items`, route => route.fulfill({ status: 422, json: { error: "Try again" } }), { times: 1 });
  await save.click();
  await page.locator("#dialog [role=alert]").waitFor();
  assert.equal(await page.inputValue("#ps-comment"), "Field observation");
  await page.route(`**/api/projects/${project}`, route => route.fulfill({ status: 500, json: { error: "Refresh failed" } }), { times: 1 });
  await save.click();
  await page.getByText("Refresh failed", { exact: true }).waitFor();
  await page.locator("#dialog").waitFor({ state: "hidden", timeout: 2000 });
  const notes = (await items()).filter(entry => entry.title === "Field observation");
  assert.equal(notes.length, 1);
  assert.ok(notes[0].body.includes(`astwerk:pdf/${report.file}#page=1`));
});

test("Office pages and tabs remember their positions and a damaged file can still be downloaded", async (t) => {
  const { open, add, show, viewer, page } = await desk(t, { phone: true });
  const book = await add("xlsx", workbook({ Main: Array.from({ length: 205 }, (_, i) => ["Tree", i]), Next: [["Birch"]] }));
  const slides = await add("pptx", presentation(Array.from({ length: 27 }, (_, i) => textBox("Slide " + (i + 1)))));
  const doc = await add("docx", word(paragraph("First").repeat(400) + paragraph("Last")));
  const broken = await add("pdf", Buffer.from("%PDF-1.4 missing body"));
  await open("dashboard");
  await show(book);
  await viewer.locator("[data-vw=rows-on]").click();
  await viewer.getByText("204", { exact: true }).last().waitFor();
  await viewer.getByRole("tab", { name: "Main" }).press("ArrowRight");
  await viewer.getByText("Birch").waitFor();
  await page.keyboard.press("ArrowLeft");
  await viewer.getByText("204", { exact: true }).last().waitFor();
  assert.equal(await viewer.locator("tbody tr").count(), 5);
  await show(slides);
  const number = viewer.locator(".vw-number");
  await number.fill("26");
  await number.press("Enter");
  await viewer.getByText("Slide 26", { exact: true }).waitFor();
  assert.ok(await viewer.locator(".vw-info").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await viewer.locator("[data-vw=overview]").click();
  await viewer.locator('[data-slide="27"]').click();
  await viewer.getByText("Slide 27", { exact: true }).waitFor();
  await show(doc);
  await viewer.locator("[data-vw=more]").click();
  await viewer.getByText("Last").waitFor();
  assert.equal(await viewer.locator(".vw-paper p").count(), 401);
  await show(broken);
  await viewer.locator(".notice-state.error a").waitFor();
});

test("redrawing twice while thumbnails wait never starts a request to /undefined", async (t) => {
  const { open, add, show, page, viewer } = await desk(t);
  const picture = await add("png", png(320, 80)), bad = [];
  page.on("request", (req) => { if (req.url().endsWith("/undefined")) bad.push(req.url()); });
  await open("tree");
  await page.evaluate(async (id) => {
    const { entryLead, item, loadThumbnails } = await import("/core.js");
    const holder = document.createElement("div");
    holder.id = "preview-test";
    holder.innerHTML = entryLead(item(id), "");
    document.body.append(holder);
    loadThumbnails(holder);
    loadThumbnails(holder);
  }, picture.id);
  await page.locator("#preview-test .loaded img").waitFor({ state: "attached" });
  await show(picture);
  await viewer.getByText("320 × 80 pixels").waitFor();
  assert.deepEqual(bad, []);
});

test("F10/F11: partial Word and Excel previews show the limitation", async t => {
  const { open, add, show, viewer } = await desk(t);
  const book = await add("xlsx", workbook({ Main: '<sheetData><row r="1"><c r="A1"><v>5</v></c><c r="ZZ1"><v>6</v></c></row></sheetData>' }));
  const doc = await add("docx", word(paragraph("Intro") + '<w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>'));
  await open("dashboard");
  await show(book);
  await viewer.getByText("Some rows or columns are only available in the original file.").waitFor();
  await show(doc);
  await viewer.getByText("Some content is only available in the original file.").waitFor();
});
