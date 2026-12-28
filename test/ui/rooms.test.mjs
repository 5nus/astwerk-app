import assert from "node:assert/strict";
import test from "node:test";
import { png } from "../files.mjs";
import { astwerk, until } from "./page.mjs";

test("dashboard links show saved addresses and links in text even below closed folders", async t => {
  const { page, open, call, project, context } = await astwerk(t, { language: "de" });
  const add = (kind, title, fields = {}) => call("POST", `/api/projects/${project}/items`, { kind, title, parent: null, ...fields });
  const trees = await add("topic", "Bäume"), fruit = await add("topic", "Obst", { parent: trees.id });
  const url = "https://trees.example.org/tree?id=3&lang=de", site = await add("source", "Birne & Apfel", { parent: fruit.id, url, body: `[Noch einmal](${url})` });
  const note = await add("note", "Ernte", { url: "https://example.org/plan", body: [
    "[Kalender](https://calendar.example.org/pick)", "www.example.org/seasons", "`https://in-code.example.org`",
    "```", "https://in-fence.example.org", "```", "[Keine Website](javascript:alert(1))", "<mailto:team@example.org>",
  ].join("\n") });
  await add("source", "Ohne Webadresse");
  const visits = [];
  await context.route(/^https:\/\/(?:[a-z-]+\.)?example\.org\//, route => {
    visits.push([route.request().url(), route.request().headers().referer]);
    return route.fulfill({ contentType: "text/plain", body: "Destination" });
  });
  await open("dashboard");
  const tab = page.getByRole("tab", { name: "Links" });
  await tab.click();
  const addresses = page.locator(".outline a"), destinations = () => addresses.evaluateAll(rows => rows.map(a => a.getAttribute("href")).sort());
  assert.deepEqual(await destinations(), [url, "https://calendar.example.org/pick", "https://www.example.org/seasons", "https://example.org/plan"].sort());
  assert.ok(await addresses.evaluateAll(rows => rows.every(a => a.target === "_blank" && a.relList.contains("noopener") && a.textContent.includes(a.hostname))));
  assert.equal(await page.getByText("Ohne Webadresse", { exact: true }).count(), 0);
  await page.selectOption("#dash-scope", String(trees.id));
  assert.deepEqual(await destinations(), [url]);
  assert.deepEqual(visits, [], "listing an address does not load it");
  const [outside] = await Promise.all([context.waitForEvent("page"), addresses.click()]);
  await outside.waitForLoadState();
  assert.deepEqual(visits, [[url, undefined]]);
  await outside.close();
  await page.locator(`.outline [data-act="open"][data-id="${site.id}"]`).click();
  assert.equal(await page.locator("#ed-url").inputValue(), url);
  await page.keyboard.press("Escape");
  await page.selectOption("#dash-scope", "");
  await call("PATCH", `/api/items/${note.id}`, { body: "", url: null, previous: { url: note.url, body: note.body } });
  await page.evaluate(async () => (await import("/core.js")).reload());
  assert.deepEqual(await destinations(), [url]);
  await page.reload();
  await page.locator(".outline a").waitFor();
  assert.equal(await tab.getAttribute("aria-selected"), "true");
  await page.getByRole("tab", { name: "Quellen" }).click();
  await page.locator(".outline .ol-name", { hasText: "Ohne Webadresse" }).waitFor();
});

test("a dashboard topic returns to the same folder and filter after a subtopic and reload", async t => {
  const { page, open, call, context } = await astwerk(t, { language: "de" });
  const items = [{ id: 1, title: "Obst", kind: "topic", parent: null },
    ...Array.from({ length: 60 }, (_, i) => ({ id: i + 2, kind: "topic", title: `Sorte ${i + 1}`, parent: 1 })),
    { id: 62, title: "Ernte", kind: "topic", parent: 61 }];
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "Garten" }, items, links: [] });
  await open("dashboard", id);
  await page.getByRole("tab", { name: "Quellen" }).click();
  await page.selectOption("#dash-scope", { label: "Obst" });
  const folder = page.locator(".outline .folder").filter({ hasText: "Sorte 60" }).locator(".ol-go");
  await folder.focus();
  const position = () => page.locator(".outline").evaluate(el => el.scrollTop);
  const before = await position();
  assert.ok(before > 0);
  await folder.press("Enter");
  await page.locator(".tp-head h1", { hasText: "Sorte 60" }).waitFor();
  assert.equal(await page.locator(".switch [aria-selected=true]").getAttribute("data-view"), "dashboard");
  await page.locator(".ct-row.sub .ct-main", { hasText: "Ernte" }).click();
  await page.locator(".tp-head h1", { hasText: "Ernte" }).waitFor();
  await page.reload();
  const back = page.getByRole("button", { name: "Zurück zum Dashboard" });
  await back.waitFor();
  await context.setOffline(true);
  await back.click();
  await folder.waitFor();
  assert.equal(new URL(page.url()).hash, `#/p/${id}/dashboard`);
  assert.equal(await page.locator("#dash-scope option:checked").textContent(), "Obst");
  assert.equal(await page.getByRole("tab", { name: "Quellen" }).getAttribute("aria-selected"), "true");
  assert.equal(await position(), before);
  assert.ok(await folder.evaluate(el => el === document.activeElement));
});

test("a dashboard topic gives Escape to the editor and menu before going back", async t => {
  const { page, open, call, project } = await astwerk(t);
  const add = body => call("POST", `/api/projects/${project}/items`, body);
  const { id } = await add({ kind: "topic", title: "Apples", parent: null });
  await add({ kind: "note", title: "Harvest", parent: id });
  await add({ kind: "task", title: "Pick the apples", parent: id });
  await open("dashboard");
  const tasks = page.locator(".dash .td-browser");
  await tasks.locator("[data-folder] .td-main", { hasText: "Apples" }).click();
  await tasks.locator(".todo-title", { hasText: "Pick the apples" }).waitFor();
  const row = page.locator(`.outline [data-topic="${id}"]`);
  await row.click({ button: "right" });
  await page.locator("#menu [data-act=topic-open]").click();
  await page.locator(".ct-main", { hasText: "Harvest" }).click();
  await page.locator("#editor").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#editor").waitFor({ state: "hidden" });
  await page.locator("#top-more [data-act=topic-menu]").click();
  await page.locator("#menu").waitFor();
  await page.keyboard.press("Escape");
  assert.ok(await page.locator(".topic-page").isVisible());
  await page.keyboard.press("Escape");
  await row.waitFor();
  assert.equal(await tasks.locator(".td-column").count(), 1, "returning from a topic also starts at the top of the task folders");
  assert.equal(await tasks.locator(".td-active").count(), 0);
  for (const leave of [() => page.keyboard.press("Alt+ArrowUp"), () => page.locator("#top [data-act=home]").click()]) {
    await row.locator(".ol-go").click();
    await page.locator(".topic-page").waitFor();
    await leave();
    await row.waitFor();
  }
});

test("the same topic URL remembers the origin of each history entry", async t => {
  const { page, open, call, project } = await astwerk(t);
  const { id } = await call("POST", `/api/projects/${project}/items`, { kind: "topic", title: "Apples", parent: null });
  await open("dashboard");
  await page.locator(`.outline .ol-go[data-id="${id}"]`).click();
  const dashboard = page.getByRole("button", { name: "Back to dashboard" });
  const whiteboard = page.getByRole("button", { name: "On the whiteboard" });
  await dashboard.waitFor();
  const url = page.url();
  await page.locator(".switch [data-view=tree]").click();
  await page.locator("#top .loc-step [data-act=topic-menu]").click();
  await page.locator("#menu [data-act=topic-open]").click();
  await whiteboard.waitFor();
  assert.equal(page.url(), url);
  await page.goBack();
  await page.locator("#stage").waitFor();
  await page.goBack();
  await dashboard.waitFor();
  await page.goForward();
  await page.locator("#stage").waitFor();
  await page.goForward();
  await whiteboard.click();
  await page.locator("#stage").waitFor();
  await page.locator(".switch [data-view=tree]").press("ArrowRight");
  await page.locator(".switch [data-view=dashboard]:focus").waitFor();
});

test("a dashboard topic stays reachable by touch and returns to the scrolled page", async t => {
  const { page, open, call } = await astwerk(t, { phone: true, context: { viewport: { width: 320, height: 640 } } });
  const items = Array.from({ length: 28 }, (_, i) => ({ id: i + 1, title: `Apple ${i + 1}`, kind: "topic", parent: null }));
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "Fruit" }, items, links: [] });
  await open("dashboard", id);
  const last = page.locator(".outline .ol-go").last();
  await last.evaluate(el => el.scrollIntoView({ block: "center" }));
  const position = () => page.locator(".dash").evaluate(el => el.scrollTop);
  const before = await position();
  assert.ok(before > 0);
  await last.tap();
  const back = page.getByRole("button", { name: "Back to dashboard" });
  assert.ok(await back.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  await back.tap();
  await last.waitFor();
  assert.equal(await position(), before);
});

test("a dashboard topic deleted here or elsewhere returns to the project overview", async t => {
  const { page, open, call, project } = await astwerk(t);
  const root = `/api/projects/${project}`;
  const add = title => call("POST", `${root}/items`, { kind: "topic", title, parent: null });
  const first = await add("Plums"), second = await add("Pears");
  await open("dashboard");
  const button = id => page.locator(`.outline .ol-go[data-id="${id}"]`);
  await button(first.id).click();
  await page.locator("#top-more [data-act=topic-menu]").click();
  await page.locator("#menu [data-act=topic-delete]").click();
  await button(second.id).waitFor();
  await button(first.id).waitFor({ state: "detached" });
  await button(second.id).click();
  await page.locator(".topic-page").waitFor();
  const { rev } = await call("GET", `${root}/rev`);
  await call("DELETE", `/api/items/${second.id}?expected_revision=${rev}`);
  await page.reload();
  await page.locator(".dash").waitFor();
  assert.equal(new URL(page.url()).hash, `#/p/${project}/dashboard`);
  assert.equal(await button(second.id).count(), 0);
});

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
  await into({ page }, room);
}

async function into({ page }, room) {
  await page.locator("#top [data-act=areas]").click();
  await page.locator(`#menu [data-section="${room}"], #menu [data-key="${room}"]`).click();
  await page.locator(`#stage[data-room="${room}"] .reading h2`).first().waitFor({ state: "attached" });
}

test("in an open branch the rooms begin with what belongs to it", async t => {
  const { page, open, call } = await astwerk(t), items = [{ id: 1, title: "Roof", kind: "topic", parent: null }, { id: 2, title: "Cellar", kind: "topic", parent: null }, { id: 3, title: "Beams", kind: "topic", parent: 1 },
    { id: 4, title: "Tile catalogue", kind: "source", parent: 1, url: "https://example.org/tiles" }, { id: 5, title: "Timber prices", kind: "source", parent: 3, url: "https://example.org/timber" }, { id: 6, title: "Damp report", kind: "source", parent: 2, url: "https://example.org/damp" }];
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "House" }, items, links: [] }), topics = Object.fromEntries((await call("GET", `/api/projects/${id}`)).items.map((entry) => [entry.title, entry.id]));
  const files = page.locator(".collection[data-section=sources] .lib-column:last-child [data-file] b"), folders = page.locator(".collection[data-section=sources] .lib-column:last-child [data-folder-id]"), tool = (name) => page.locator(`.collection[data-section=sources] [data-lib="${name}"]`);
  const branch = async (title) => { await open(title ? `tree/${topics[title]}` : "tree", id); await into({ page }, "sources"); };
  await branch("Roof");
  await until(async () => (await files.allTextContents()).join() === "Tile catalogue");
  assert.match(await folders.first().textContent(), /Beams/);
  await tool("back").click();
  assert.deepEqual((await files.allTextContents()).sort(), ["Damp report", "Tile catalogue", "Timber prices"], "the rest is one step away");
  await branch("Cellar");
  await until(async () => (await files.allTextContents()).join() === "Damp report");
  await branch("");
  await until(async () => (await files.count()) === 3);
});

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

test("folders follow the mind map without moving tasks or double counting shared ones", async t => {
  const { page, open, call, project } = await astwerk(t, { language: "de" });
  const add = (kind, title, parent = null) => call("POST", `/api/projects/${project}/items`, { kind, title, parent });
  const trees = await add("topic", "Obst"), fruit = await add("topic", "Kirschen", trees.id), apples = await add("topic", "Äpfel", trees.id);
  const prune = await add("task", "Schneiden", fruit.id), spray = await add("task", "Spritzen"), misc = await add("task", "Werkzeug putzen");
  const rev = async () => (await call("GET", `/api/projects/${project}/rev`)).rev;
  await call("PUT", `/api/projects/${project}/todos`, { expected_revision: await rev(), operations: [
    { op: "assign_task", id: spray.id, topics: [apples.id, fruit.id], add_only: true },
  ] });
  const before = await rev();
  await open("dashboard");
  const folder = id => page.locator(`.td-browser [data-folder="@topic:${id}"] .td-main`), rows = id => page.locator(`.td-browser [data-task="${id}"]`);
  assert.deepEqual(await page.locator(".td-browser [data-folder] span").allTextContents(), ["Obst"]);
  assert.equal(await folder(trees.id).locator("small").textContent(), "0/2");
  assert.equal(await rows(misc.id).count(), 1);
  assert.equal(await rows(spray.id).count(), 0);
  await folder(trees.id).press("ArrowRight");
  assert.deepEqual(await page.locator(".td-column:last-child [data-folder] span").allTextContents(), ["Kirschen", "Äpfel"]);
  assert.ok(await folder(fruit.id).evaluate(el => el === document.activeElement));
  await page.keyboard.press("ArrowRight");
  assert.equal(await rows(prune.id).count(), 1);
  assert.equal(await rows(spray.id).count(), 1);
  await page.keyboard.press("ArrowLeft");
  assert.equal(await rows(prune.id).count(), 0);
  assert.ok(await folder(fruit.id).evaluate(el => el === document.activeElement));
  await page.keyboard.press("ArrowLeft");
  assert.ok(await folder(trees.id).evaluate(el => el === document.activeElement));
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  assert.equal(await rows(spray.id).count(), 1);
  assert.equal(await rows(prune.id).count(), 0);
  assert.equal(await rev(), before);
  await rows(spray.id).locator(".todo-check").click();
  await until(async () => await folder(trees.id).locator("small").textContent() === "1/2");
  await folder(fruit.id).click();
  assert.equal(await rows(spray.id).locator('[aria-checked="true"]').count(), 1);
  assert.deepEqual((await call("GET", `/api/projects/${project}`)).todos, { folders: [], assignments: {} });

  await open();
  await page.locator("#top [data-act=areas]").click();
  await page.locator("#menu [data-act=find-todos]").click();
  await folder(trees.id).click();
  const search = page.locator(".td-search input");
  await search.fill("Kirschen");
  assert.equal(await rows(spray.id).count(), 1);
  await rows(prune.id).locator("[data-locate]").click();
  assert.equal(await folder(trees.id).getAttribute("aria-expanded"), "true");
  assert.ok(await rows(prune.id).isVisible());
  assert.ok((await rows(prune.id).boundingBox()).x > (await folder(fruit.id).boundingBox()).x);
  await page.locator('.td-filter [data-status="done"]').click();
  assert.equal(await folder(trees.id).locator("small").textContent(), "1/2", "the folder keeps its total when filtering rows");
  assert.equal(await rows(prune.id).count(), 0);
  assert.equal(await rows(spray.id).count(), 1);
  assert.equal(await rows(misc.id).count(), 0);
});

test("on a phone, topic paths sit next to manual folders and only show tasks without one", async t => {
  const { page, open, call, project } = await astwerk(t, { phone: true });
  const base = `/api/projects/${project}`;
  const { id: top } = await call("POST", base + "/items", { kind: "topic", title: "Garden", parent: null });
  const { id: child } = await call("POST", base + "/items", { kind: "topic", title: "Greenhouse ".repeat(20), parent: top });
  const { id: buy } = await call("POST", base + "/items", { kind: "task", title: "Buy tomatoes", parent: child });
  const { id: plant } = await call("POST", base + "/items", { kind: "task", title: "Plant out", parent: child });
  const { rev } = await call("GET", base + "/rev");
  await call("PUT", base + "/todos", { expected_revision: rev, operations: [
    { op: "create_folder", folder: "errands", name: "Errands", container: null },
    { op: "create_folder", folder: "shop", name: "Shop", container: "errands" },
    { op: "file_task", id: buy, folders: ["shop"] },
  ] });
  await open("dashboard");
  const folder = name => page.locator(`[data-folder="${name}"] .td-main`);
  assert.deepEqual(await page.locator(".td-browser [data-folder] span").allTextContents(), ["Errands", "Garden"]);
  await folder("@topic:" + top).tap();
  const sub = folder("@topic:" + child);
  assert.equal(await sub.locator("small").textContent(), "0/1");
  assert.equal(await page.locator(`[data-task="${buy}"]`).count(), 0);
  assert.ok(await page.locator(".td-row").evaluateAll(rows => rows.every(el => el.scrollWidth <= el.clientWidth + 1)));
  await sub.tap();
  await page.locator(`[data-task="${plant}"]`).waitFor();
  await page.locator(".td-ancestors").tap();
  await page.getByRole("menuitem", { name: "Folders", exact: true }).tap();
  await folder("errands").tap();
  await folder("shop").tap();
  assert.equal(await page.locator(`[data-task="${plant}"]`).count(), 0);
  assert.equal(await page.locator(".td-browser .todo-title").textContent(), "Buy tomatoes");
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

test("Organize tasks stays reachable on the narrow board even without tasks", async t => {
  const { page, open } = await astwerk(t, { phone: true, language: "de" });
  await open();
  await page.locator("#top [data-act=areas]").tap();
  await page.locator("#menu [data-act=td-organize]").tap();
  const dialog = page.locator("#dialog");
  await dialog.getByText("Es gibt keine offenen Aufgaben zum Einsortieren.").waitFor();
  await dialog.locator("[data-organize=automatic]").tap();
  await dialog.getByText("Deine KI", { exact: true }).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
  await dialog.locator("[data-organize=setup]").tap();
  await page.locator("[data-section=assistant]").waitFor({ state: "attached" });
});
test("files without descriptions stay visible until a meaningful caption is saved", async t => {
  const app = await astwerk(t), { base, project, page, items, call } = app;
  const response = await fetch(`${base}/api/projects/${project}/files?name=south-wall.png`, { method: "POST", headers: { "Content-Type": "image/png" }, body: png(320, 80) });
  const [{ id, file }] = await response.json();
  const doc = await call("POST", `/api/projects/${project}/items`, { title: "Painting", kind: "document", body: "# Painting\n\nWait until the frost is over before painting." });
  await enter(app, "documents");
  const room = page.locator('.reading [data-section="documents"] .library, [data-section="documents"].reading .library').first();
  const pending = room.getByText("Description needed", { exact: true }).first();
  await pending.waitFor();
  await room.locator(`[data-file="${doc.id}"]`).click();
  assert.match(await room.locator(".lib-inspector").innerText(), /Wait until the frost/);
  await room.locator(`[data-file="${id}"]`).click();
  assert.match(await room.locator(".lib-inspector").innerText(), /What does this image show/);
  await room.locator("[data-act=describe-entry]").click();
  const field = page.locator("#entry-description");
  await field.fill("south-wall.png");
  await page.locator("#dialog .actions .primary").click();
  await page.locator("#dialog [role=alert]").waitFor();
  const caption = "Green swatch for the south wall paint selection.";
  await field.fill(caption);
  await page.locator("#dialog .actions .primary").click();
  await field.waitFor({ state: "hidden" });
  await pending.waitFor({ state: "detached" });
  const saved = (await items()).find(item => item.id === id);
  assert.equal(saved.file, file);
  assert.equal(saved.metadata[0].value, caption);
  assert.equal(saved.body, "");
});
for (const phone of [false, true]) test(`temporary workspaces hold drafts and uploads at a single branch${phone ? " on a phone" : ""}`, async t => {
  const app = await astwerk(t, { phone, language: phone ? "de" : "en" }), { call, page, project, items } = app, url = `/api/projects/${project}/temporary`;
  const [a, b] = await items(), state = () => call("GET", url);
  await call("POST", url, { body: "Old unsorted idea" });
  await enter(app, "temp");
  const room = page.locator(".reading .board-temp"), current = room.locator("#tp-current"), go = page.locator("#dialog[open] [value=go]");
  const create = async (name, id) => {
    await room.locator("[data-act=temp-space-new]").click();
    await page.fill("#tp-name", name);
    await page.selectOption("#tp-topic", String(id));
    await go.click();
    await room.locator(".temp-branch", { hasText: id === a.id ? a.title : b.title }).waitFor();
    assert.equal(await room.locator(".temp-card").count(), 0);
    return current.inputValue();
  };
  const x = await create("Draft <one>", a.id);
  await room.locator("header .temp-add").click();
  assert.equal(await page.inputValue("#tp-workspace"), x);
  await page.fill("#tp-body", "Wind speeds on the south roof");
  await page.setInputFiles("#tp-files", { name: "roof.png", mimeType: "image/png", buffer: png(240, 160) });
  await go.click();
  await room.locator(".temp-card").nth(1).waitFor();
  assert.equal((await state()).items.filter(row => row.workspace === x).length, 2);
  const y = await create("Next", b.id);
  assert.notEqual(x, y);
  assert.equal(await room.locator(".temp-spaces").evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await current.selectOption(x);
  const note = room.locator(".temp-card", { hasText: "Wind speeds" });
  await note.locator(".temp-open").click();
  await page.selectOption("#tp-workspace", y);
  await go.click();
  await room.locator(".temp-branch", { hasText: b.title }).waitFor();
  assert.equal(await room.locator(".temp-card").count(), 1);
  await note.locator("[data-act=temp-keep]").click();
  assert.equal(await page.inputValue("#tk-parent"), String(b.id));
  await page.selectOption("#tk-kind", "note");
  assert.ok(await page.locator("#tk-description").isHidden());
  await page.selectOption("#tk-kind", "document");
  await page.fill("#tk-description", "Wind conditions for planning the rooftop garden.");
  await go.click();
  await room.locator("[data-act=temp-space-delete]").waitFor();
  const kept = (await items()).find(row => row.title.startsWith("Wind speeds"));
  assert.equal(kept.parent, b.id);
  assert.equal(kept.metadata[0].value, "Wind conditions for planning the rooftop garden.");
  await room.locator("[data-act=temp-space-delete]").click();
  await go.click();
  await room.getByText("Old unsorted idea", { exact: true }).waitFor();
  const after = await state();
  assert.deepEqual(after.workspaces.map(s => s.id), [x]);
  assert.equal(after.items.find(row => row.file).workspace, x);
});
test("the overview goes from an imported long document to just the outstanding descriptions", async t => {
  const { page, open, call } = await astwerk(t);
  const items = [
    { id: 1, title: "Greenhouse", kind: "document", parent: null, body: "The north wall needs new glass before the winter.\n".repeat(12) },
    { id: 2, title: "Shed", kind: "document", parent: null, body: "The door sticks when it rains." },
  ];
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "Wood" }, items, links: [] });
  const doc = await call("POST", `/api/projects/${id}/items`, { title: "Windows", kind: "document", metadata: [
    { name: "Summary", value: "Q4 2026" }, { name: "Zusammenfassung", value: "Double glazing reduces heating costs in the greenhouse." },
  ] });
  await open("control/overview", id);
  const list = page.locator("[aria-labelledby=cc-descriptions]");
  assert.match(await list.innerText(), /Greenhouse/);
  assert.doesNotMatch(await list.innerText(), /Shed|Windows/);
  await list.locator("[data-act=cc-descriptions]").click();
  const files = page.locator(".reading .library");
  await files.locator("nav [data-folder-id=missing]").waitFor();
  const row = files.locator("[data-file]");
  assert.equal(await row.count(), 1);
  await row.click();
  const inspector = files.locator(".lib-inspector");
  assert.match(await inspector.innerText(), /From the document.*north wall/);
  await files.locator("nav [data-folder-id=all]").click();
  await files.locator(`[data-file="${doc.id}"]`).click();
  assert.match(await inspector.locator(".ed-summary").innerText(), /Double glazing/);
  await inspector.locator("[data-act=describe-entry]").click();
  assert.match(await page.inputValue("#entry-description"), /^Double glazing/);
});
test("a topic offers its own workspaces even before Temporary is visible", async t => {
  const { page, open, items, project, call } = await astwerk(t);
  const [{ id: topic }, other] = await items(), url = `/api/projects/${project}/temporary`;
  const choose = async () => {
    await page.locator(".nucleus .paper-head").hover();
    await page.locator(`.nucleus [data-act="topic-menu"][data-id="${topic}"]`).click();
    await page.locator("#menu [data-act=temp-space-topic]").click();
  };
  await open("tree/" + topic);
  await choose();
  assert.equal(await page.inputValue("#tp-topic"), String(topic));
  await page.fill("#tp-name", "Drafts");
  await page.locator("#dialog [value=go]").click();
  await page.locator(".reading .board-temp .temp-branch").waitFor();
  const space = page.locator(".reading #tp-current");
  assert.match(await space.locator("option:checked").innerText(), /Drafts/);
  const add = async (name, id) => call("POST", url + "/spaces", { op: "create_workspace", topic: id, name, expected_revision: (await call("GET", url)).revision });
  const { workspace } = await add("Second draft", topic);
  await add("Different branch", other.id);
  await page.evaluate(async () => (await import("/core.js")).reload());
  await page.locator('.room-nav [data-key="map"]').click();
  await choose();
  const choices = page.locator("#menu [data-act=temp-space-show]");
  assert.deepEqual(await choices.allTextContents(), ["Drafts", "Second draft"]);
  await choices.last().click();
  await page.locator(".reading .board-temp .temp-branch").waitFor();
  assert.equal(await space.inputValue(), workspace);
});
test("on a phone the quick look asks about the image and offers a working caption field", async t => {
  const app = await astwerk(t, { phone: true }), { page, base, project, items } = app;
  const response = await fetch(`${base}/api/projects/${project}/files?name=roof.png`, { method: "POST", headers: { "Content-Type": "image/png" }, body: png(240, 90) });
  const [{ id }] = await response.json();
  await enter(app, "documents");
  const file = page.locator(`.reading [data-file="${id}"]`);
  await file.tap();
  const summary = page.locator(".quick-look .ed-summary");
  assert.match(await summary.innerText(), /What does this image show/);
  await summary.locator("[data-act=describe-entry]").tap();
  const caption = "Green sample for the planned roof tiles.";
  await page.fill("#entry-description", caption);
  await page.locator("#dialog .actions .primary").tap();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.equal((await items()).find(item => item.id === id).metadata[0].value, caption);
  await file.tap();
  assert.ok((await summary.innerText()).includes(caption));
});
