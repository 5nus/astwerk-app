import assert from "node:assert/strict";
import test from "node:test";
import { astwerk } from "./page.mjs";

const refresh = page => page.evaluate(async () => (await import("/core.js")).reload());
const submit = async page => {
  await page.locator('#dialog [value="go"]').click();
  await page.waitForFunction(() => !document.querySelector("#dialog").open || document.querySelector("#dialog .error-box"));
};

for (const action of ["delete", "edit", "keep"]) test("K01/P01: a repeated temporary " + action + " cannot replace or remove unseen content", async t => {
  const { call, page, project, open } = await astwerk(t), url = "/api/projects/" + project + "/temporary";
  const entry = await call("POST", url, { title: "First", body: "Old" });
  await open();
  await page.locator(".zone > [data-key=temp]").waitFor({ state: "attached" });
  await page.locator("#top [data-act=areas]").click();
  await page.locator('#menu [data-section="temp"], #menu [data-key="temp"]').click();
  await page.locator('.reading [data-act=temp-' + (action === "edit" ? "open" : action) + ']').click();
  if (action === "edit") await page.locator("#tp-body").fill("My draft");
  await call("PATCH", url + "/" + entry.id, { revision: entry.revision, title: "Newer", body: "Another author" });
  await submit(page);
  await page.locator("#dialog .error-box").waitFor();
  await submit(page);
  const items = (await call("GET", url)).items;
  assert.deepEqual(items.map(item => [item.title, item.body]), [["Newer", "Another author"]]);
  assert.ok(await page.locator("#dialog .error-box").isVisible());
  if (action === "edit") {
    assert.equal(await page.locator("#tp-body").inputValue(), "My draft");
    assert.match(await page.locator("#tp-now pre").textContent(), /Another author/);
  }
});

test("K01: a pending task folder rename cannot overwrite the revision acquired during a refresh", async t => {
  const { call, page, project, open } = await astwerk(t), url = "/api/projects/" + project;
  const change = async operation => call("PUT", url + "/todos", { expected_revision: (await call("GET", url + "/rev")).rev, operations: [operation] });
  await change({ op: "create_folder", folder: "a", name: "First", container: null });
  await open("dashboard");
  await page.locator('[data-folder="a"] .td-more').click();
  await page.locator("#menu").getByText("Rename or move", { exact: false }).click();
  await page.locator("#td-name").fill("My draft");
  await change({ op: "edit_folder", folder: "a", name: "Another name" });
  await refresh(page);
  await submit(page);
  assert.equal((await call("GET", url)).todos.folders.find(f => f.id === "a").name, "Another name");
  assert.equal(await page.locator("#td-name").inputValue(), "My draft");
  await page.locator("#dialog .error-box").waitFor();
});

test("K01: a stale task topic selection never erases a link acquired while the dialog was open", async t => {
  const { call, page, project, open } = await astwerk(t), url = "/api/projects/" + project;
  const add = (title, kind) => call("POST", url + "/items", { title, kind });
  const a = await add("A", "topic"), b = await add("B", "topic"), task = await add("Task", "task");
  await open("dashboard");
  await page.evaluate(async id => { void (await import("/rooms/assign.js")).assignDialog(id); }, task.id);
  await page.locator('.tt-list input[value="' + a.id + '"]').check();
  await call("POST", "/api/links", { from: task.id, to: b.id, relation: "relates" });
  await refresh(page);
  await submit(page);
  const links = async () => (await call("GET", url)).links.filter(link => link.from === task.id).map(link => link.to);
  assert.deepEqual(await links(), [b.id]);
  await page.locator("#dialog .error-box").waitFor();
  await submit(page);
  assert.deepEqual(await links(), [b.id]);
});

test("P01/X01: a move confirmed after restoring the same IDs never changes the restored board", async t => {
  const { call, page, project, open, items } = await astwerk(t);
  const add = (title, kind) => call("POST", "/api/projects/" + project + "/items", { title, kind, parent: null });
  const target = await add("Still appears", "topic"), note = await add("Original", "note");
  await call("POST", "/api/backups/create", {});
  const { backups: [{ id }] } = await call("GET", "/api/backups");
  await open("dashboard");
  await page.evaluate(async id => { window.moving = (await import("/entry/menu.js")).moveItem(id); }, note.id);
  await page.locator('#pick-list [value="' + target.id + '"]').check();
  const { confirmation } = await call("POST", "/api/backups/preview", { id });
  await call("POST", "/api/backups/restore", { id, confirmation });
  await refresh(page);
  await page.locator('#dialog [value="go"]').click();
  await page.evaluate(() => window.moving);
  assert.equal((await items()).find(item => item.id === note.id).parent, null);
});

test("K01: a repeated topic rename does not replace a competing rename", async t => {
  const { call, page, project, open, items } = await astwerk(t);
  const topic = await call("POST", "/api/projects/" + project + "/items", { title: "First", kind: "topic" });
  await open("dashboard");
  await page.evaluate(async id => { await import("/board/topics.js"); void (await import("/core.js")).ACTIONS["topic-rename"]({ dataset: { id } }); }, topic.id);
  await page.locator("#tr-title").fill("My draft");
  await call("PATCH", "/api/items/" + topic.id, { previous: { title: topic.title }, title: "Newer" });
  await submit(page);
  await page.locator("#dialog .error-box").waitFor();
  await submit(page);
  assert.equal((await items()).find(item => item.id === topic.id).title, "Newer");
  assert.equal(await page.locator("#tr-title").inputValue(), "My draft");
});

test("U01/U02: cancelling a permanent deletion keeps the unsaved temporary draft and its previous version", async t => {
  const { call, page, project, open } = await astwerk(t), url = "/api/projects/" + project + "/temporary";
  const entry = await call("POST", url, { title: "First", body: "Old" });
  await open();
  await page.evaluate(async id => { await import("/rooms/temporary.js"); void (await import("/core.js")).ACTIONS["temp-open"]({ dataset: { id } }); }, entry.id);
  await page.locator("#tp-body").fill("Unsaved work");
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator('#dialog [value="delete"]').click();
  assert.ok(await page.locator("#dialog[open] #tp-body").isVisible());
  assert.equal(await page.locator("#tp-body").inputValue(), "Unsaved work");
  assert.equal((await call("GET", url)).items[0].body, "Old");
  page.once("dialog", dialog => dialog.accept());
  await page.locator('#dialog [value="delete"]').click();
  await page.locator("#dialog[open]").waitFor({ state: "detached" });
  assert.equal((await call("GET", url)).items.length, 0);
});

test("K01/U03: a task created in a topic has its link immediately, changing its assignment is one request", async t => {
  const { call, page, project, open } = await astwerk(t), url = "/api/projects/" + project;
  const topic = title => call("POST", url + "/items", { title, kind: "topic" });
  const a = await topic("A"), b = await topic("B");
  await open("dashboard");
  await page.evaluate(async id => (await import("/core.js")).go("topic", id), a.id);
  const writes = [];
  page.on("request", r => { if (r.method() !== "GET") writes.push(new URL(r.url()).pathname); });
  await page.locator('[data-act="topic-task-new"]').click();
  await page.locator("#tp-task-title").fill("Made with assignment");
  await submit(page);
  const board = await call("GET", url), task = board.items.find(item => item.title === "Made with assignment");
  assert.ok(board.links.some(link => link.from === task.id && link.to === a.id));
  assert.deepEqual(writes, [url + "/todos"]);
  await page.evaluate(async id => { void (await import("/rooms/assign.js")).assignDialog(id); }, task.id);
  await page.locator('.tt-list input[value="' + a.id + '"]').uncheck();
  await page.locator('.tt-list input[value="' + b.id + '"]').check();
  await submit(page);
  assert.deepEqual((await call("GET", url)).links.filter(link => link.from === task.id).map(link => link.to), [b.id]);
  assert.deepEqual(writes, [url + "/todos", url + "/todos"]);
});

async function inclusion(t, duplicate = false) {
  const own = await astwerk(t), { page, open, call, project } = own;
  const source = await call("POST", "/api/projects/" + project + "/items", { title: "From here", parent: null });
  const target = await call("POST", "/api/projects", { name: "Another" });
  const second = duplicate && await call("POST", "/api/projects", { name: "Another" });
  await open("dashboard");
  await page.evaluate(async id => {
    await import("/entry/links.js");
    void (await import("/core.js")).ACTIONS["item-include"]({ dataset: { id } });
  }, source.id);
  await page.locator('#inc-project').waitFor();
  await page.locator("#inc-topic option").first().waitFor({ state: "attached" });
  return { ...own, source, target, second };
}

test("M1/U05: including content in another project distinguishes equal names", async t => {
  const { page, target, second, items } = await inclusion(t, true);
  for (const id of [target.id, second.id]) {
    const option = page.locator('#inc-project option[value="' + id + '"]');
    assert.ok((await option.textContent()).includes("#" + id));
  }
  await page.locator("#inc-project").selectOption(String(second.id));
  await submit(page);
  assert.deepEqual(await items(target.id), []);
  assert.equal((await items(second.id)).length, 1);
});

for (const what of ["source", "target"]) test("P01/U05: inclusion checks a concurrent change to the " + what, async t => {
  const { call, page, target, source, items } = await inclusion(t);
  if (what === "source") await call("PATCH", "/api/items/" + source.id, { title: "Replaced", expected_revision: source.item_revision });
  else await call("PATCH", "/api/projects/" + target.id, { name: "Renamed", expected_revision: target.rev });
  await submit(page);
  assert.deepEqual(await items(target.id), []);
  assert.ok(await page.locator("#dialog .error-box").isVisible());
});

test("U03/UI-4: retry after a lost inclusion reply leaves a single live reference", async t => {
  const { page, target, source, items } = await inclusion(t);
  const pattern = "**/api/projects/" + target.id + "/*";
  await page.route(pattern, async route => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await submit(page);
  await page.unroute(pattern);
  assert.equal((await items(target.id)).length, 1);
  await submit(page);
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await items(target.id)).map(entry => entry.body), ["![[#" + source.id + "]]"]);
});

for (const picker of ["move", "links", "assignment"]) test("U05: duplicate topic titles in " + picker + " identify the chosen entry", async t => {
  const { call, page, project, open } = await astwerk(t);
  const add = kind => call("POST", "/api/projects/" + project + "/items", { kind, title: "Similar", parent: null });
  const first = await add("topic"), second = await add("topic"), task = await add("task");
  await open("dashboard");
  await page.evaluate(async ([picker, id]) => {
    if (picker === "move") void (await import("/entry/menu.js")).moveItem(id);
    if (picker === "assignment") void (await import("/rooms/assign.js")).assignDialog(id);
    if (picker === "links") {
      await import("/entry/links.js");
      void (await import("/core.js")).ACTIONS["manage-links"]({ dataset: { id } });
    }
  }, [picker, task.id]);
  for (const entry of [first, second]) {
    const label = page.locator('#dialog label:has(input[value="' + entry.id + '"])');
    assert.ok((await label.textContent()).includes("#" + entry.id));
  }
});
