import assert from "node:assert/strict";
import test from "node:test";
import { mapProject } from "./map-project.mjs";
import { until } from "./page.mjs";

async function garden(t, options) {
  const app = await mapProject(t, { language: "de", ...options }), { page, open, add } = app;
  const tree = await add("topic", "Garten"), harvest = await add("topic", "Ernte", tree), other = await add("topic", "Werkstatt", tree);
  const card = id => page.locator(`#stage .folded[data-id="${id}"]`), count = id => card(id).locator('[data-act="branch-tasks"]');
  const tasks = page.locator('#stage[data-room="todo"] .reading .td-browser');
  const folder = id => page.locator(`.td-browser [data-folder="${id}"] .td-main`);
  const room = async id => {
    await open("tree/" + id);
    await page.locator(`#stage .nucleus[data-id="${id}"]`).waitFor();
    await page.locator('#top [data-act="areas"]').click();
    await page.locator('#menu [data-act="find-todos"]').click();
    await tasks.waitFor();
  };
  return { ...app, tree, harvest, other, card, count, tasks, folder, room };
}

test("every visit to the dashboard starts at the folders, while editing stays in place", async t => {
  const { page, tree, harvest, other, add, link, file, rev, open, folder } = await garden(t);
  const own = await add("task", "Entwurf", other), apple = await add("task", "Pflücken", harvest);
  const loose = await add("task", "Anrufen");
  await link(harvest, apple);
  await file([
    { op: "create_folder", folder: "desk", name: "Redaktion", container: null },
    { op: "file_task", id: own, folders: ["desk"] },
  ]);
  const before = await rev(), panel = page.locator(".dash .td-browser");
  const home = async () => {
    await panel.locator('.td-column:only-child [data-folder="desk"]').waitFor();
    assert.deepEqual(await panel.locator(".td-path [data-go]").allTextContents(), ["Ordner"]);
    assert.deepEqual(await panel.locator("[data-folder] .td-main span").allTextContents(), ["Redaktion", "Garten"]);
    assert.deepEqual(await panel.locator(".todo-title bdi").allTextContents(), ["Anrufen"]);
    assert.equal(await panel.locator(".td-active, [aria-expanded=true]").count(), 0);
    assert.doesNotMatch(await panel.innerText(), /Inbox|Eingang/);
  };
  await open("dashboard");
  await home();
  await folder("desk").click();
  await panel.locator(`[data-task="${own}"]`).waitFor();
  await page.locator(".switch [data-view=dashboard]").click();
  await home();
  await folder("desk").click();
  await page.reload();
  await home();
  await folder("desk").click();
  await page.locator(".switch [data-view=tree]").click();
  await page.locator("#stage").waitFor();
  await page.locator(".switch [data-view=dashboard]").click();
  await home();
  assert.equal(await rev(), before, "the overview changes no assignments");
  await folder("@topic:" + tree).press("ArrowRight");
  await folder("@topic:" + harvest).press("ArrowRight");
  await panel.locator(`[data-task="${apple}"] .todo-check`).click();
  await until(async () => await folder("@topic:" + tree).locator("small").textContent() === "1/1");
  assert.equal(await panel.locator(".td-column:last-child .todo-title bdi").textContent(), "Pflücken");
  await page.keyboard.press("2");
  await home();
  assert.ok(await panel.locator(`[data-task="${loose}"]`).isVisible());
});

test("creating and refiling a task never saves a topic path as a manual folder", async t => {
  const { page, tree, harvest, add, open, folder, file, call, project } = await garden(t);
  await add("task", "Körbe holen", harvest);
  await file([{ op: "create_folder", folder: "own", name: "Garten", container: null }]);
  await open("dashboard");
  await folder("own").waitFor();
  assert.deepEqual(await page.locator(".dash .td-browser [data-folder] .td-main span").allTextContents(), ["Garten", "Garten · Thema"]);
  await folder("@topic:" + tree).click();
  await folder("@topic:" + harvest).click();
  await page.locator('.dash header [data-act="todo-new"]').click();
  const dialog = page.locator("#dialog");
  assert.match(await dialog.innerText(), /Gehört zum Thema „Ernte“/);
  assert.doesNotMatch(await dialog.innerText(), /Eingang|Inbox/);
  assert.deepEqual(await dialog.locator(".td-choices input").evaluateAll(all => all.map(input => input.value)), ["own"]);
  await dialog.locator("#todo-new-title").fill("Äpfel sortieren");
  await dialog.locator("#todo-new-title").press("Enter");
  const row = page.locator(".dash .td-column:last-child .todo", { hasText: "Äpfel sortieren" });
  await row.waitFor();
  const id = Number(await row.getAttribute("data-task")), board = () => call("GET", `/api/projects/${project}`);
  const data = await board();
  assert.equal(data.todos.assignments[id], undefined);
  assert.equal(data.todos.folders.length, 1);
  assert.equal(await folder("@topic:" + harvest).locator("small").textContent(), "0/2");
  await row.locator(".todo-title").click();
  await page.locator('#editor [data-act="td-assign"]').waitFor();
  assert.equal(await page.locator('#editor [data-act="td-assign"]').innerText(), "Ordner zuweisen");
  await page.keyboard.press("Escape");
  await page.locator("#editor").waitFor({ state: "hidden" });
  const assign = async chosen => {
    await row.locator(".td-more").click();
    await page.getByRole("menuitem", { name: /Ordner zuweisen/ }).click();
    await dialog.locator('.td-choices [value="own"]').setChecked(chosen);
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await row.waitFor({ state: "detached" });
  };
  await assign(true);
  assert.deepEqual((await board()).todos.assignments[id], ["own"]);
  await page.locator(".switch [data-view=dashboard]").click();
  await page.locator(".dash .td-column:only-child").waitFor();
  await folder("own").click();
  await row.waitFor();
  await assign(false);
  assert.equal((await board()).todos.assignments[id], undefined);
  await folder("@topic:" + tree).click();
  await folder("@topic:" + harvest).click();
  assert.equal(Number(await row.getAttribute("data-task")), id);
});

test("dragging only files in real folders and dropping at the top keeps other assignments", async t => {
  const { page, tree, add, open, folder, file, call, project, rev, tasks } = await garden(t);
  const shared = await add("task", "Rechnen"), automatic = await add("task", "Messen", tree);
  await file([
    { op: "create_folder", folder: "top", name: "Arbeit", container: null },
    { op: "create_folder", folder: "keep", name: "Wichtig", container: null },
    { op: "file_task", id: shared, folders: ["top", "keep"] },
  ]);
  const before = await rev();
  await open("tree");
  await page.locator('#top [data-act="areas"]').click();
  await page.locator('#menu [data-act="find-todos"]').click();
  await tasks.waitFor();
  await folder("top").click();
  const row = id => tasks.locator(`[data-task="${id}"]`);
  const topic = folder("@topic:" + tree);
  await row(shared).dragTo(topic);
  assert.equal(await rev(), before);
  await row(shared).dragTo(tasks.locator(".td-column:first-child .board-scroll"));
  await row(shared).waitFor({ state: "detached" });
  await topic.click();
  await row(automatic).dragTo(folder("top"));
  await topic.waitFor({ state: "detached" });
  assert.deepEqual((await call("GET", `/api/projects/${project}`)).todos.assignments, { [shared]: ["keep"], [automatic]: ["top"] });
  await folder("top").click();
  await row(automatic).waitFor();
});

test("a folded branch separates open work from review, without an active AI or duplicate links", async t => {
  const { tree, harvest, other, card, count, open, link, ai, tasks, page, call, project, rev } = await garden(t);
  const apple = await ai("task", "Apfel pflücken", harvest);
  assert.ok(apple.review);
  await link(harvest, apple.id);
  await open("tree/" + tree);
  await card(harvest).waitFor();
  assert.equal(await count(harvest).count(), 1);
  assert.match(await count(harvest).getAttribute("aria-label"), /1 offene Aufgabe.*Ernte/);
  assert.equal(await card(harvest).locator(".waiting").textContent(), "1 ungeprüft");
  assert.ok(await card(harvest).evaluate(el => el.querySelector(".waiting").getBoundingClientRect().bottom <= el.querySelector(".mn-tasks").getBoundingClientRect().top));
  assert.equal(await card(other).locator(".waiting, .mn-tasks, .wick").count(), 0);
  await count(harvest).press("Enter");
  await tasks.waitFor();
  assert.deepEqual(await tasks.locator(".todo-title bdi").allTextContents(), ["Apfel pflücken"]);
  assert.equal(await tasks.locator(".todo-title:focus").count(), 1);
  await tasks.locator(".todo-check").click();
  await until(async () => !(await tasks.locator(".todo").count()), "the open list drops the completed task");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+ArrowUp");
  await card(harvest).waitFor();
  assert.equal(await count(harvest).count(), 0);
  assert.equal(await card(harvest).locator(".waiting").textContent(), "1 ungeprüft");
  await call("POST", `/api/projects/${project}/review`, { ids: [apple.id], expected_revision: await rev() });
  await card(harvest).locator(".waiting").waitFor({ state: "detached" });
  assert.equal(await card(harvest).locator(".mn-tasks, .wick").count(), 0);
});

test("a full page of folded topics keeps each task count reachable on a sideways phone", async t => {
  const { tree, harvest, other, count, tasks, open, add, page } = await garden(t, { phone: true });
  const topics = [harvest, other];
  while (topics.length < 12) topics.push(await add("topic", "Beet " + topics.length, tree));
  for (const id of topics) await add("task", "Ernten " + id, id);
  await open("tree/" + tree);
  await count(harvest).waitFor();
  await page.setViewportSize({ width: 844, height: 390 });
  const buttons = page.locator("#stage .mn-tasks");
  await until(async () => await buttons.count() === 12, "one count per branch");
  await until(async () => buttons.evaluateAll(list => list.every(button => {
    const { left, right, top, width, height } = button.getBoundingClientRect();
    const card = button.closest(".paper-head").getBoundingClientRect();
    return (right <= card.left || left >= card.right) && width >= 28 && height >= 14 &&
      button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  })), "each count has room for a tap");
  await count(other).tap();
  await tasks.waitFor();
  assert.deepEqual(await tasks.locator(".todo-title bdi").allTextContents(), ["Ernten " + other]);
});

test("one task assigned across a subtree counts once, and its number opens only that branch's open work", async t => {
  const { tree, harvest, other, card, count, tasks, open, link, add, page } = await garden(t);
  const apples = await add("topic", "Äpfel", harvest), pears = await add("topic", "Birnen", harvest);
  const shared = await add("task", "Korb holen", apples);
  await link(shared, pears);
  const linked = await add("task", "Saft pressen");
  await link(harvest, linked);
  await add("task", "Erledigt", harvest, "done");
  await add("task", "Fremd", other);
  await open("tree/" + tree);
  await card(harvest).waitFor();
  assert.equal(await count(harvest).innerText(), "2");
  assert.equal(await card(harvest).locator(".waiting").count(), 0);
  await count(harvest).click();
  await tasks.waitFor();
  assert.equal(await tasks.locator('[data-status="open"]').getAttribute("aria-pressed"), "true");
  assert.deepEqual(await tasks.locator(".todo-title bdi").allTextContents(), ["Korb holen", "Saft pressen"]);
  await tasks.locator('[data-status="all"]').click();
  assert.equal(await tasks.locator(".todo").count(), 3);
  assert.equal(await page.locator(".td-browser [data-all-tasks]").first().isVisible(), true);
});

test("without custom folders the branch shows subtopics and its direct tasks together", async t => {
  const { page, harvest, other, tasks, room, link, add, rev } = await garden(t);
  const apples = await add("topic", "Äpfel", harvest), pears = await add("topic", "Birnen", harvest);
  const shared = await add("task", "Korb holen", apples);
  await link(shared, pears);
  await link(other, shared);
  const note = await add("note", "Vorrat", harvest);
  const nested = await add("task", "Kiste holen", note);
  await add("task", "Fremd", other);
  const before = await rev();
  await room(harvest);
  assert.deepEqual(await tasks.locator("[data-folder] .td-main span").allTextContents(), ["Äpfel", "Birnen"]);
  assert.deepEqual(await tasks.locator(".todo-title bdi").allTextContents(), ["Kiste holen"]);
  for (const id of [apples, pears]) {
    const folder = tasks.locator(`[data-folder="@topic:${id}"] .td-main`);
    assert.equal(await folder.locator("small").textContent(), "0/1");
    await folder.click();
    assert.equal(await tasks.locator(`.td-column:last-child [data-task="${shared}"]`).count(), 1);
    await tasks.locator('[data-go=""]').click();
  }
  await page.locator(".reading .td-search input").fill("Kiste");
  await tasks.locator(`[data-locate="${nested}"]`).click();
  assert.ok(await tasks.locator(`[data-task="${nested}"]`).isVisible(), "locating a task below a note opens the containing topic");
  await tasks.locator('[data-task-view="list"]').click();
  assert.deepEqual(await tasks.locator(".todo-title bdi").allTextContents(), ["Korb holen", "Kiste holen"]);
  assert.equal(await rev(), before);
});

for (const phone of [false, true]) test(`an open branch keeps the dashboard's folders, direct tasks and single task identities${phone ? " on a phone" : ""}`, async t => {
  const { page, harvest, other, tasks, folder, file, add, link, rev, room, open } = await garden(t, { phone });
  const shared = await add("task", "Beschriften", harvest), direct = await add("task", "Zeichnen", harvest);
  const outside = await add("task", "Reparieren", other), linked = await add("task", "Fotografieren");
  await link(linked, harvest);
  await file([
    { op: "create_folder", folder: "desk", name: "Redaktion", container: null },
    { op: "create_folder", folder: "words", name: "Texte", container: "desk" },
    { op: "create_folder", folder: "pictures", name: "Bilder", container: "desk" },
    { op: "create_folder", folder: "tools", name: "Werkzeug", container: null },
    { op: "file_task", id: shared, folders: ["words", "pictures"] },
    { op: "file_task", id: linked, folders: ["pictures"] },
    { op: "file_task", id: outside, folders: ["words", "tools"] },
  ]);
  const before = await rev();
  await open("dashboard");
  await folder("desk").click();
  await folder("words").click();
  await page.locator(`.dash .td-row[data-task="${outside}"]`).waitFor();
  await room(harvest);
  const mode = layout => tasks.locator(`[data-task-view="${layout}"]`);
  const rows = () => tasks.locator(".td-column:last-child .todo").evaluateAll(els => els.map(el => Number(el.dataset.task)));
  const go = id => tasks.locator(`[data-go="${id}"]`).click();
  assert.equal(await mode("folders").getAttribute("aria-pressed"), "true");
  assert.equal(await tasks.locator(".td-column").last().getAttribute("data-col"), "words");
  assert.deepEqual(await rows(), [shared]);
  assert.equal(await folder("tools").count(), 0);
  assert.equal(await folder("desk").locator("small").textContent(), "0/2");
  await go("desk");
  await folder("pictures").click();
  assert.deepEqual(await rows(), [shared, linked]);
  await mode("list").press("Enter");
  assert.ok(await mode("list").evaluate(button => document.activeElement === button));
  assert.equal(await tasks.locator(".td-path").isVisible(), false);
  assert.deepEqual(await rows(), [shared, direct, linked]);
  const search = page.locator(".reading .td-search input");
  await search.fill("Reparieren");
  assert.deepEqual(await rows(), []);
  await search.fill("");
  await mode("folders").click();
  await go("");
  assert.equal(await tasks.locator('[data-folder="@inbox"]').count(), 0);
  assert.deepEqual(await rows(), [direct]);
  await folder("desk").press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await rows(), [shared]);
  assert.equal(await rev(), before, "navigation never writes a folder, a task or an assignment");
  await tasks.locator(`[data-task="${shared}"] .todo-check`).click();
  await until(async () => await folder("desk").locator("small").textContent() === "1/2");
  await go("desk");
  await folder("pictures").click();
  assert.equal(await tasks.locator(`[data-task="${shared}"] .todo-check`).getAttribute("aria-checked"), "true");
  await tasks.locator("[data-all-tasks]").first().click();
  assert.equal(await folder("tools").count(), 1);
});

test("a new empty subfolder stays open and can receive its first task in the branch", async t => {
  const { page, harvest, tasks, folder, file, add, room, items } = await garden(t);
  const first = await add("task", "Lesen", harvest);
  await file([
    { op: "create_folder", folder: "desk", name: "Redaktion", container: null },
    { op: "file_task", id: first, folders: ["desk"] },
  ]);
  await room(harvest);
  await folder("desk").click();
  await tasks.locator('[data-task-view="list"]').click();
  await page.locator('.reading header [data-act="td-folder"]').click();
  await page.locator("#td-name").fill("Texte");
  assert.equal(await page.locator("#td-parent").inputValue(), "desk");
  await page.locator("#td-name").press("Enter");
  await tasks.locator(".td-path [data-go]", { hasText: "Texte" }).waitFor();
  assert.equal(await tasks.locator('[data-task-view="folders"]').getAttribute("aria-pressed"), "true");
  await page.locator('.reading header [data-act="todo-new"]').click();
  await page.locator("#todo-new-title").fill("Korrigieren");
  assert.ok(await page.locator("#dialog .td-choices label", { hasText: "Texte" }).locator("input").isChecked());
  await page.locator("#todo-new-title").press("Enter");
  await tasks.locator(".td-column:last-child .todo-title", { hasText: "Korrigieren" }).waitFor();
  assert.equal(await folder("desk").locator("small").textContent(), "0/2");
  await tasks.locator('[data-task-view="list"]').click();
  assert.deepEqual(await tasks.locator(".todo-title bdi").allTextContents(), ["Lesen", "Korrigieren"]);
  assert.equal((await items()).filter(entry => entry.title === "Korrigieren").length, 1);
});

test("a folder hidden by the branch filter comes back with all tasks", async t => {
  const { page, harvest, other, tasks, folder, file, add, room, open } = await garden(t);
  const local = await add("task", "Korb holen", harvest), outside = await add("task", "Reparieren", other);
  await file([
    { op: "create_folder", folder: "tools", name: "Werkzeug", container: null },
    { op: "file_task", id: outside, folders: ["tools"] },
  ]);
  await open("dashboard");
  await folder("tools").click();
  await page.locator(`.dash .td-row[data-task="${outside}"]`).waitFor();
  await room(harvest);
  assert.equal(await folder("tools").count(), 0);
  assert.equal(await tasks.locator(`[data-task="${outside}"]`).count(), 0);
  await tasks.locator("[data-all-tasks]").first().click();
  assert.equal(await tasks.locator(".td-column").last().getAttribute("data-col"), "tools");
  assert.equal(await tasks.locator(`[data-task="${local}"]`).count(), 0);
  assert.equal(await tasks.locator(`[data-task="${outside}"]`).count(), 1);
});
