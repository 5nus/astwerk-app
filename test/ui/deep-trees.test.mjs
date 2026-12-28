import assert from "node:assert/strict";
import { test } from "node:test";
import { astwerk } from "./page.mjs";

const size = 12_000;

test("F04/F05: opening a large pasted table and finding an incomplete label stay responsive", async t => {
  const { page, open, project, call, items } = await astwerk(t);
  const body = "|  |\n".repeat(5000) + "Table end\n# A" + " ".repeat(4000) + "B";
  const { id } = await call("POST", `/api/projects/${project}/items`, { title: "Table", body, kind: "note", parent: null });
  await open();
  const leaf = page.locator(`.mleaf[data-id="${id}"]`);
  assert.match(await leaf.locator(".leaf-desc").textContent(), /Table end/);
  await leaf.locator(".leaf-pill [data-act=open]").click();
  const doc = page.locator("#ed-doc");
  assert.match(await doc.textContent(), /Table end/);
  assert.equal((await items()).find(item => item.id === id).body, body);
  const probe = await page.evaluate(async body => {
    const { opening, rankItems } = await import("/shared/search.mjs");
    const { markdown, plain } = await import("/core.js");
    const [hit] = rankItems([{ id: 1, title: "A", body: "zebra " + "[".repeat(80_000) }], { query: "zebra" }).results;
    const begin = performance.now(), excerpt = hit.describe({ size: 160 }).excerpt, found = performance.now();
    const word = opening("z".repeat(60_000)), read = performance.now();
    const drawn = String(markdown(body)).includes("Table end") && plain(body).includes("Table end");
    return { excerpt, word, drawn, search: found - begin, opening: read - found, table: performance.now() - read };
  }, body);
  assert.match(probe.excerpt, /zebra/);
  assert.ok(probe.word.startsWith("zzz"));
  assert.ok(probe.drawn);
  t.diagnostic(`Search ${probe.search} ms, opening ${probe.opening} ms, table ${probe.table} ms`);
  assert.ok(probe.search < 200 && probe.opening < 200 && probe.table < 200, JSON.stringify(probe));
});

async function setup(t, kind) {
  const board = await astwerk(t), { page, open, call } = board;
  const rows = Array.from({ length: size }, (_, n) => ({ id: n + 1, parent: n || null, title: "T" + (n + 1), kind, body: "" }));
  rows.push({ id: size + 1, parent: size, kind: "note", title: "Deepest", body: "Leaf :: Blatt" });
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "Deep" }, items: rows, links: [] });
  await open("dashboard", id);
  const error = await page.locator("#view [role=alert]").first().textContent({ timeout: 100 }).catch(() => null);
  assert.equal(error, null);
  await page.locator(".dash").waitFor();
  const data = await page.evaluate(async () => {
    const { S, trail, subtree, entriesIn, depthOf, familyOf } = await import("/core.js");
    const last = S.data.items.find(it => it.title === "Deepest").id;
    const top = S.data.items.find(it => it.title === "T1").id;
    return { top, last, family: familyOf(last), depth: depthOf(last), count: subtree(null).length, trail: trail(last).length, entries: entriesIn(top) };
  });
  assert.equal(data.count, size + 1);
  assert.equal(data.trail, size + 1);
  assert.equal(data.depth, size + 1);
  assert.equal(data.top, data.family);
  assert.equal(data.entries, kind === "topic" ? 1 : size);
  const go = async (view, at = null) => page.evaluate(async ([view, at]) => (await import("/core.js")).go(view, at), [view, at]);
  return { ...board, ...data, id, go };
}

test("E8/P08: a real 12,000-topic import opens on dashboard, contents, learning, document and map", async t => {
  const { page, go, last } = await setup(t, "topic");
  assert.ok(await page.locator(".outline .ol-row").count() <= 300);
  await go("contents");
  await page.locator('#view [data-act="open"][data-id="' + last + '"]').first().waitFor();
  await go("learn");
  await page.locator(".ln-step", { hasText: "Deepest" }).waitFor();
  await go("compose");
  await page.locator(".cp-tree").waitFor();
  assert.ok(await page.locator(".cp-tree li").count() <= 300);
  const head = page.locator(".cp-tree details").first();
  await head.locator("summary span").click();
  await page.waitForFunction(() => document.querySelectorAll(".cp-tree details").length === 1);
  await head.locator("summary span").click();
  await page.locator(".cp-tree details").nth(1).waitFor();
  const first = head.locator("input");
  await first.uncheck();
  await page.waitForFunction(() => !document.querySelectorAll(".cp-tree input:checked").length);
  await first.check();
  await page.waitForFunction(() => document.querySelectorAll(".cp-tree input:checked").length > 1);
  assert.equal(await page.locator("#cp-scope option").count(), size + 1);
  const parent = await page.evaluate(async id => (await import("/core.js")).item(id).parent, last);
  assert.match(await page.locator('#cp-scope [value="' + parent + '"]').innerText(), /T12000/);
  await go("compose", parent);
  await page.locator('.cp-tree [data-entry="' + last + '"]').waitFor();
  await go("tree", parent);
  await page.locator("#stage").waitFor();
  assert.match(await page.locator("#stage").innerText(), /Deepest/);
  await go("dashboard");
  await page.locator(".dash").waitFor();
});

test("E8: nested notes remain accessible and dashboard and contents render in pages", async t => {
  const { page, go, last } = await setup(t, "note");
  assert.ok(await page.locator(".ol-row.file").count() <= 200);
  await go("contents");
  await page.locator('#view [data-act="open"]').first().waitFor();
  await page.evaluate(async id => (await import("/parts.js")).openItem(id), last);
  assert.equal(await page.locator("#ed-title").inputValue(), "Deepest");
  assert.ok(await page.locator(".ed-path [data-act=ed-topic]").count() <= 12);
  assert.match(await page.locator(".ed-path").innerText(), /T12000/);
});

test("the dashboard finds a deep link and only renders the chosen folder path", async t => {
  const { page, open, call } = await astwerk(t);
  const items = Array.from({ length: size }, (_, n) => ({ id: n + 1, parent: n || null, title: "Layer " + (n + 1), kind: "topic", body: "" }));
  items.push({ id: size + 1, parent: size, kind: "task", status: "open", title: "Leaf", body: "https://example.org/deep" });
  const { id } = await call("POST", "/api/import", { format: "astwerk", version: 1, project: { name: "Deep" }, items, links: [],
    todos: { folders: [], assignments: { [size + 1]: [] } } });
  await open("dashboard", id);
  const folders = page.locator(".td-browser [data-folder] .td-main");
  assert.equal(await folders.count(), 1);
  for (let depth = 1; depth <= 4; depth++) {
    assert.equal(await folders.last().locator("span").textContent(), "Layer " + depth);
    assert.equal(await folders.last().getAttribute("aria-expanded"), "false");
    assert.equal(await folders.last().locator("small").textContent(), "0/1");
    await folders.last().click();
    assert.equal(await folders.count(), depth + 1);
  }
  await page.getByRole("tab", { name: "Links" }).click();
  assert.equal(await page.locator(".outline a").getAttribute("href"), "https://example.org/deep");
});

test("E8: folders keep the last destination and allow returning to hidden ancestors", async t => {
  const { page, open } = await astwerk(t);
  await open("dashboard");
  await page.locator(".td-browser").waitFor();
  const result = await page.evaluate(async size => {
    const { S, render, topicPaths } = await import("/core.js");
    const { enter, filing } = await import("/rooms/folders.js");
    S.data.todos.folders = Array.from({ length: size }, (_, n) => ({ id: "f" + (n + 1), parent: n ? "f" + n : null, name: "Folder " + (n + 1) }));
    const last = "f" + size;
    enter(last);
    render();
    const { way, named } = filing();
    return { way: way(last).length, named: named(last), dup: topicPaths([1, 2].map(id => ({ id, parent: null, kind: "topic", title: "Test" }))) };
  }, size);
  assert.equal(result.way, size);
  assert.match(result.named, /#f12000.*Folder 12000$/);
  assert.ok(result.named.length < 200);
  assert.deepEqual(result.dup.map(it => it.path), ["Test · #1", "Test · #2"]);
  assert.ok(await page.locator(".td-column").count() <= 10);
  await page.locator('.td-column[data-col="f12000"]').waitFor();
  await page.locator('.td-ancestors').click();
  await page.locator("#td-ancestor").selectOption("f24");
  await page.locator("#dialog").getByRole("button", { name: "Open", exact: true }).click();
  await page.locator('.td-column[data-col="f24"]').waitFor();
});
