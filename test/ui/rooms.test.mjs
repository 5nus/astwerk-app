import assert from "node:assert/strict";
import test from "node:test";
import { png } from "../files.mjs";
import { astwerk, until } from "./page.mjs";

test("the active dashboard row follows the editor through switches, external edits and Escape", async t => {
  const { page, open, call, project } = await astwerk(t);
  const add = title => call("POST", `/api/projects/${project}/items`, { title, kind: "note", parent: null });
  const first = await add("Magnolia"), second = await add("Beech");
  await open("dashboard");
  const button = id => page.locator(`.dash [data-act="open"][data-id="${id}"]`);
  const active = () => page.locator(".ol-row.file.active .ol-name").allTextContents();
  await button(first.id).focus();
  await page.keyboard.press("Enter");
  await page.locator("#editor").waitFor();
  assert.deepEqual(await active(), ["Magnolia"]);
  await button(second.id).click();
  assert.deepEqual(await active(), ["Beech"]);
  await call("PATCH", `/api/items/${second.id}`, { title: "Weeping beech", previous: { title: "Beech" } });
  await page.evaluate(async () => (await import("/core.js")).reload());
  assert.deepEqual(await active(), ["Weeping beech"]);
  await page.locator("#ed-title").focus();
  await page.keyboard.press("Escape");
  await page.locator("#editor").waitFor({ state: "hidden" });
  assert.deepEqual(await active(), []);
  assert.ok(await button(first.id).evaluate(el => el === document.activeElement));
});

async function enter({ page, open }, room) {
  await open();
  await page.locator(`.zone > [data-key="${room}"]`).waitFor({ state: "attached" });
  await page.locator("#top [data-act=areas]").click();
  await page.locator(`#menu [data-section="${room}"], #menu [data-key="${room}"]`).click();
  await page.locator(`#stage[data-room="${room}"] .reading h2`).first().waitFor({ state: "attached" });
}

test("offscreen dashboard entries stay reachable by keyboard and keep their scroll position", async t => {
  const { page, open, call } = await astwerk(t);
  const items = Array.from({ length: 240 }, (_, n) => ({ id: n + 1, title: `Leaf ${n + 1}`, kind: "note", parent: null, body: "A tree" }));
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "Wood" }, items, links: [] });
  await open("dashboard", id);
  const more = page.locator(".outline .list-more"), last = page.locator(".outline [data-act=open]").last();
  await more.focus();
  await page.keyboard.press("Enter");
  await more.waitFor({ state: "detached" });
  assert.equal(await page.locator(".outline [data-act=open]").count(), items.length);
  await last.focus();
  await until(() => last.evaluate(button => !button.closest(".unseen") && button.getBoundingClientRect().bottom <= innerHeight));
  const name = await last.locator(".ol-name").textContent();
  await page.keyboard.press("Enter");
  await page.locator("#editor :focus").first().waitFor();
  assert.equal(await page.locator("#ed-title").inputValue(), name);
  await page.keyboard.press("Escape");
  await page.locator("#editor").waitFor({ state: "hidden" });
  assert.ok(await last.evaluate(button => button === document.activeElement && button.getBoundingClientRect().bottom <= innerHeight));
});

test("the stroke of a completed task survives a slow save and clears when reopened", async t => {
  const { page, open, call, project } = await astwerk(t, { phone: true, context: { serviceWorkers: "block" } });
  const { rev } = await call("GET", `/api/projects/${project}/rev`);
  const { refs } = await call("PUT", `/api/projects/${project}/todos`, { expected_revision: rev, operations: [
    { op: "create_folder", folder: "tools", name: "Tools", container: null },
    { op: "create", ref: "@one", parent: null, fields: { kind: "task", title: "Fetch spade", status: "open", body: "" } },
    { op: "file_task", id: "@one", folders: ["tools"] },
  ] });
  await open("dashboard");
  await page.locator('[data-folder="tools"] .td-main').tap();
  const row = page.locator(`.td-row[data-task="${refs["@one"]}"]`), check = row.locator(".todo-check");
  const line = () => row.locator(".ink").evaluate(el => getComputedStyle(el).backgroundImage);
  for (const delay of [0, 800]) {
    if (delay) await page.route("**/api/items/" + refs["@one"], async route => {
      await new Promise(resolve => setTimeout(resolve, delay));
      await route.continue();
    }, { times: 1 });
    await check.tap();
    await row.locator('[aria-checked=true]').waitFor();
    assert.match(await line(), /gradient/, "the mark stays through the first confirmed draw");
    await page.evaluate(async () => (await import("/core.js")).reload());
    assert.match(await line(), /gradient/, "a second read immediately after the save keeps the finished line");
    await check.tap();
    await row.locator('[aria-checked=false]').waitFor();
    assert.equal(await line(), "none");
  }
});

test("the task room keeps the add button and nested tasks legible on a phone", async t => {
  const { page, open, call, project } = await astwerk(t, { phone: true });
  const { rev } = await call("GET", `/api/projects/${project}/rev`);
  await call("PUT", `/api/projects/${project}/todos`, { expected_revision: rev, operations: [
    { op: "create_folder", folder: "garden", name: "Tools", container: null },
    { op: "create_folder", folder: "shed", name: "Shed", container: "garden" },
    { op: "create", ref: "@one", parent: null, fields: { kind: "task", title: "Fetch spade", status: "open", body: "" } },
    { op: "file_task", id: "@one", folders: ["garden"] },
  ] });
  await open();
  await page.locator("#top [data-act=areas]").tap();
  await page.locator("#menu [data-act=find-todos]").tap();
  const room = page.locator(".reading .board-todos"), add = room.locator("header [data-act=todo-new]");
  await room.locator('[data-folder="garden"] .td-main').tap();
  await room.locator('[data-folder="shed"] .td-main').tap();
  assert.equal(await add.evaluate(el => el.offsetWidth), 41);
  const task = room.locator(".todo-title", { hasText: "Fetch spade" });
  assert.equal(await task.evaluate(el => getComputedStyle(el).fontSize), "15px");
  await add.tap();
  const folder = page.locator("#dialog .td-choices label", { hasText: "Shed" });
  const input = folder.locator("input"), checked = await input.isChecked();
  await folder.tap();
  assert.equal(await input.isChecked(), !checked);
});

test("a missing link preview keeps the address, the saved article and a working retry", async t => {
  const app = await astwerk(t, { context: { serviceWorkers: "block" } }), { call, page, project } = app, url = "https://nursery.example.org/trees?list=3";
  const { id } = await call("POST", `/api/projects/${project}/items`, { kind: "source", title: "Pear trees", url, body: "## Saved article\n\nQuince rootstock" });
  let retries = 0;
  await page.route(`**/api/items/${id}/link*`, route => {
    const refresh = new URL(route.request().url()).searchParams.get("refresh") === "1";
    if (refresh) retries++;
    return route.fulfill({ json: refresh ? { title: "New harvest", description: "Conference" } : { error: "Der Server nursery.example.org wurde nicht gefunden." } });
  });
  await enter(app, "sources");
  const source = page.locator(`.reading [data-file="${id}"]`);
  await source.click();
  await source.press("Space");
  const card = page.locator("#dialog[open] .link-card"), alert = card.getByRole("alert");
  assert.match(await alert.innerText(), /nursery\.example\.org[\s\S]*The server nursery\.example\.org was not found\./);
  const original = alert.getByRole("link", { name: "Open page" });
  assert.equal(await original.getAttribute("href"), url);
  assert.equal(await original.getAttribute("target"), "_blank");
  await alert.getByRole("button", { name: "Try again" }).click();
  await card.getByRole("link", { name: "New harvest" }).waitFor();
  assert.equal(await alert.count(), 0);
  assert.equal(retries, 1);
  await card.getByRole("button", { name: "Read article" }).click();
  assert.equal(await page.locator(".reader-text").innerText(), "Quince rootstock");
});

test("the gallery fills the preview while columns show the whole picture", async t => {
  const app = await astwerk(t), { base, project, page } = app;
  const response = await fetch(`${base}/api/projects/${project}/files?name=plan.png`, { method: "POST", headers: { "Content-Type": "image/png" }, body: png(320, 80) });
  assert.equal(response.status, 200);
  const [{ id }] = await response.json();
  // A file alone activates the Files room. Add a source to enable both shelves.
  await app.call("POST", `/api/projects/${project}/items`, { kind: "source", title: "Drawing notes", body: "Side view" });
  await enter(app, "sources");
  await page.locator(`.reading [data-file="${id}"]`).click();
  const preview = page.locator(".reading .lib-peek .src-thumb.loaded img");
  const fit = () => preview.evaluate(img => getComputedStyle(img).objectFit);
  assert.equal(await fit(), "contain");
  await page.locator(".reading [data-lib=gallery]").click();
  assert.equal(await fit(), "cover");
  await page.locator(".reading [data-lib=list]").click();
  assert.equal(await fit(), "contain");
});

test("only a custom expiry requires a time, returning to a duration still saves", async t => {
  const app = await astwerk(t), { call, page, project } = app, url = `/api/projects/${project}/temporary`;
  await call("POST", url, { title: "Check planting depth", body: "Two centimetres" });
  await enter(app, "temp");
  await page.locator(".reading .temp-open").click();
  const life = page.locator("#tp-life"), at = page.locator("#tp-at"), save = page.locator('#dialog [value="go"]');
  await life.selectOption("at");
  assert.equal(await at.isVisible(), true);
  assert.equal(await at.evaluate(el => el.validity.valueMissing), true);
  await save.click();
  assert.equal(await at.isVisible(), true);
  await life.selectOption("60");
  assert.equal(await at.isHidden(), true);
  assert.equal(await at.evaluate(el => el.validity.valid), true);
  await page.locator("#tp-title").fill("Check depth");
  await save.click();
  await page.locator("#dialog[open]").waitFor({ state: "detached" });
  await until(async () => (await call("GET", url)).items.some(entry => entry.title === "Check depth" && Math.abs(Date.parse(entry.expires) - Date.now() - 3_600_000) < 60_000));
});
