import assert from "node:assert/strict";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

async function garden(t, options) {
  const app = await astwerk(t, options), { call, page, project, items, open } = app;
  const add = fields => call("POST", `/api/projects/${project}/items`, fields);
  const { id } = await add({ kind: "topic", title: "Hazel", parent: null, body: "Old text" });
  const title = page.locator(`.mnode[data-id="${id}"] .board-key`).first();
  const entry = async () => (await items()).find(item => item.id === id);
  const start = async () => { await open("tree/" + id); await title.waitFor(); };
  return { ...app, id, add, title, entry, start };
}

test("private projects keep their own board and never request the website illustrations", async t => {
  const { page, open, id } = await garden(t);
  const site = [];
  page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/site/")) site.push(request.url()); });
  await open();
  await page.locator(`.mnode[data-id="${id}"] .family .sheen`).waitFor({ state: "attached" });
  assert.deepEqual(site, []);
});

test("the topic dialog closes if only the refresh failed", async t => {
  const { page, start, id, project, items } = await garden(t, { context: { serviceWorkers: "block" } });
  await start();
  await page.locator(".nucleus .paper-head").hover();
  await page.locator(`.nucleus [data-act="topic-menu"][data-id="${id}"]`).click();
  await page.locator('#menu [data-act="new-topic"]').click();
  await page.locator("#nt-title").fill("Seedlings");
  await page.route("**/api/projects/" + project, route => route.fulfill({ status: 500, json: { error: "Refresh failed" } }), { times: 1 });
  await page.locator("#nt-title").press("Enter");
  await page.getByText("Refresh failed", { exact: true }).waitFor();
  assert.equal((await items()).filter(entry => entry.parent === id && entry.title === "Seedlings").length, 1);
  await page.locator("#dialog").waitFor({ state: "hidden", timeout: 2000 });
});

test("K01: F2 renames a topic and repeated Save cannot overwrite a competing description", async t => {
  const { page, start, title, entry, id, call } = await garden(t);
  const dialog = page.locator("#dialog[open]"), save = () => dialog.locator('[value="go"]').click();
  await start();
  await title.press("F2");
  const field = dialog.locator("#tr-title");
  assert.equal(await field.inputValue(), "Hazel");
  await field.fill("Alder");
  await save();
  await dialog.waitFor({ state: "detached" });
  assert.equal((await entry()).title, "Alder");
  await page.locator(`.nucleus [data-act="topic-menu"][data-id="${id}"]`).click();
  await page.locator('#menu [data-act="topic-describe"]').click();
  const body = dialog.locator("#td-body");
  assert.equal(await body.inputValue(), "Old text");
  await body.fill("My draft");
  await call("PATCH", "/api/items/" + id, { body: "Newer text", previous: { body: "Old text" } });
  await save();
  await dialog.locator(".known pre").waitFor();
  assert.equal(await dialog.locator(".known pre").textContent(), "Newer text");
  assert.equal(await body.inputValue(), "My draft");
  const second = page.waitForResponse(r => r.url().endsWith("/api/items/" + id) && r.request().method() === "PATCH");
  await save();
  assert.equal((await second).status(), 409);
  assert.equal((await entry()).body, "Newer text");
  await dialog.locator(".error-box").waitFor();
  const draft = await body.inputValue();
  assert.equal(draft, "My draft");
  await dialog.locator('[value="cancel"]').click();
  await page.locator(`.nucleus [data-act="topic-menu"][data-id="${id}"]`).click();
  await page.locator('#menu [data-act="topic-describe"]').click();
  assert.equal(await body.inputValue(), "Newer text");
  await body.fill("Newer text\n" + draft);
  await save();
  await dialog.waitFor({ state: "detached" });
  assert.equal((await entry()).body, "Newer text\nMy draft");
});

test("a second arrow key still reaches the focused resize handle", async t => {
  const { page, open, add, id } = await garden(t);
  await add({ kind: "document", title: "Hazel grove", parent: id, body: "Plant in autumn." });
  await open();
  await page.locator('[data-act="areas"]:visible').click();
  await page.locator('#menu [data-act="arrange"]').click();
  const handle = page.locator('.size-grip[data-size="documents"]');
  const move = page.locator('.arrange-grip[data-area="documents"]');
  const width = () => move.evaluate(el => el.offsetWidth);
  const focused = () => handle.evaluate(el => el.matches(":focus-visible"));
  const start = await width();
  await move.press("Tab");
  assert.ok(await focused(), "Tab reaches the visible resize handle");
  await page.keyboard.press("ArrowRight");
  await until(async () => await width() > start, "the documents area grows");
  assert.ok(await focused(), "the handle stays focused after growing");
  // A second locator.press would focus the grip again and conceal a lost focus.
  await page.keyboard.press("ArrowLeft");
  await until(async () => await width() === start, "the same area shrinks again");
  assert.ok(await focused(), "the handle stays focused after shrinking");
});

test("in portrait the page controls stay in reach and a tap turns the map page", async t => {
  const { page, add, id, start } = await garden(t, { phone: true });
  for (let i = 1; i <= 7; i++) await add({ kind: "note", parent: id, title: "Leaf " + i });
  await start();
  const pager = page.locator(".mobile-pages"), next = pager.locator('[data-page="1"]');
  await next.waitFor();
  const stage = await page.locator("#stage").boundingBox(), box = await next.boundingBox();
  assert.ok(box.y >= stage.y && box.y + box.height <= stage.y + stage.height, "the entire next button fits");
  assert.ok(box.height >= 36 && box.width >= 40, "touch size");
  await next.tap();
  await until(async () => await pager.locator(".page-jump").innerText() === "2 / 2");
  assert.equal(await page.locator(".mleaf").count(), 1);
  await pager.locator('[data-page="0"]').tap();
  await until(async () => await page.locator(".mleaf").count() === 6);
  await page.setViewportSize({ width: 844, height: 390 });
  await pager.waitFor({ state: "detached" });
  await until(async () => await page.locator(".mleaf").count() === 7);
});

test("the task room stays usable when moving between topics with reduced motion", async t => {
  const { page, add, start, id } = await garden(t);
  const branch = await add({ kind: "topic", parent: id, title: "Twigs" });
  await add({ kind: "task", title: "Collect leaves", parent: branch.id });
  await start();
  await page.locator('.mnode:not(.nucleus) .board-key', { hasText: "Twigs" }).click();
  await page.locator(`.nucleus[data-id="${branch.id}"]`).waitFor();
  // A room outside the viewport is mounted on approach. The menu must work before then.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#stage.remote-hub :is(.workspace-origin .shaft, .td-track)").count(), 0);
  await page.locator('#top [data-act="areas"]').click();
  await page.locator('#menu [data-act="find-todos"]').click();
  await page.locator('#stage[data-room="todo"] .reading .td-track').waitFor();
});
