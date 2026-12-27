import assert from "node:assert/strict";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

test("Ctrl+Enter can open a second sheet before idle preloading; swapping keeps both drafts", async t => {
  const { call, page, project, open, items } = await astwerk(t);
  await page.addInitScript(() => { window.requestIdleCallback = () => 1; });
  const add = title => call("POST", `/api/projects/${project}/items`, { kind: "note", title, parent: null, body: title + " in June" });
  const first = await add("Peas"), second = await add("Beans");
  await open();
  await page.locator(`.leaf-pill [data-act=open][data-id="${first.id}"]`).click();
  await page.locator("#ed-doc").waitFor();
  await page.keyboard.press("Control+k");
  const field = page.locator("#search:focus");
  await field.fill("Beans");
  await page.locator(`.sp-hit[data-id="${second.id}"]`).waitFor();
  await field.press("Control+Enter");
  await until(async () => await page.locator("#be-title").count() || await page.locator("#ed-title").inputValue() === "Beans");
  assert.equal(await page.locator("#ed-title").inputValue(), "Peas");
  assert.equal(await page.locator("#be-title").inputValue(), "Beans");
  await page.locator("#ed-doc p").click();
  await page.locator("#ed-body").fill("Peas in May");
  await page.locator("#be-doc p").click();
  await page.locator("#be-body").fill("Beans in July");
  await page.locator("[data-act=beside-swap]").click();
  await until(async () => await page.locator("#ed-title").inputValue() === "Beans");
  assert.equal(await page.locator("#be-title").inputValue(), "Peas");
  await until(async () => {
    const saved = await items();
    return saved.find(entry => entry.id === first.id).body === "Peas in May" && saved.find(entry => entry.id === second.id).body === "Beans in July";
  }, "both entries saved to their own IDs");
});

// Click a glyph in the second occurrence. Matching the first instance in
// Markdown or stopping at the paragraph boundary would edit the wrong word.
for (const phone of [false, true]) test(`editing a formatted word with ${phone ? "touch" : "the mouse"} keeps its exact place on disk`, async t => {
  const { call, page, project, open, items } = await astwerk(t, { phone });
  const body = "## Seedlings\n\nChoose **sunflowers**.\n\nPlant **sunflowers** in April.";
  const { id } = await call("POST", `/api/projects/${project}/items`, { kind: "document", title: "Sowing", parent: null, body });
  const read = async () => {
    await page.locator(`.leaf-pill [data-act=open][data-id="${id}"]`)[phone ? "tap" : "click"]();
    await page.locator("#ed-doc strong").last().waitFor();
  };
  await open();
  await read();
  const point = await page.locator("#ed-doc strong").last().evaluate(el => {
    const range = document.createRange();
    range.setStart(el.firstChild, 3);
    range.setEnd(el.firstChild, 4);
    const { x, y, width, height } = range.getBoundingClientRect();
    return [x + width * .2, y + height / 2];
  });
  if (phone) await page.touchscreen.tap(...point);
  else await page.mouse.click(...point);
  const field = page.locator("#ed-body:focus"), at = body.lastIndexOf("flowers");
  assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.selectionEnd]), [at, at]);
  await page.keyboard.insertText("ny ");
  const wanted = body.slice(0, at) + "ny " + body.slice(at);
  assert.equal(await field.inputValue(), wanted);
  await page.locator(".ed-bar [data-act=ed-read]").click();
  await until(async () => (await items()).find(item => item.id === id).body === wanted, "saved");
  await page.reload();
  await read();
  assert.deepEqual(await page.locator("#ed-doc strong").allTextContents(), ["sunflowers", "sunny flowers"]);
});
