import assert from "node:assert/strict";
import test from "node:test";
import { mapProject } from "./map-project.mjs";
import { until } from "./page.mjs";

async function branch(t, count, { topics = 0, ...options } = {}) {
  const app = await mapProject(t, options), { page, open, add } = app;
  const id = await add("topic", "Orchard"), ids = [];
  for (let n = 1; n <= count; n++) ids.push(await add(n <= topics ? "topic" : "note", "Fruit " + n, id));
  const key = id => page.locator(`#stage .board-key[data-id="${id}"]`), focused = () => page.locator("#stage .board-key:focus").getAttribute("data-id", { timeout: 1500 });
  const start = () => open("tree/" + id);
  const number = () => page.locator("#stage .page-jump").textContent();
  return { ...app, id, ids, key, start, number, focused };
}

test("a live insertion carries the keyboard across a page boundary and deletion leaves it on the map", async t => {
  const { page, id, ids, key, start, ai, erase, number, focused } = await branch(t, 18);
  await start();
  await key(id).press("ArrowLeft");
  for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), String(ids[11]));
  const inserted = await ai("topic", "Harvest", id);
  assert.ok(inserted.review);
  await until(async () => await number() === "2 / 2", "twelfth note on its new page");
  assert.equal(await focused(), String(ids[11]));
  assert.ok(await key(ids[11]).evaluate(el => {
    const box = el.getBoundingClientRect(), stage = el.closest("#stage").getBoundingClientRect();
    return box.top >= stage.top && box.bottom <= stage.bottom && box.left >= stage.left && box.right <= stage.right;
  }), "the focused title is on screen");
  await page.keyboard.press("Enter");
  await page.locator("#ed-title").waitFor();
  assert.equal(await page.locator("#ed-title").inputValue(), "Fruit 12");
  await page.keyboard.press("Escape");
  await key(ids[11]).focus();
  await erase(ids[11]);
  await key(ids[11]).waitFor({ state: "detached" });
  assert.equal(await focused(), String(id), "the parent takes the place of the deleted note");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), String(ids[12]));
});

test("a refresh never takes the keyboard back from another control", async t => {
  const { id, ids, key, page, start, add, number } = await branch(t, 18);
  await start();
  await key(ids[10]).focus();
  const first = await add("topic", "Plums", id);
  await key(first).waitFor();
  assert.equal(await key(ids[10]).evaluate(el => el === document.activeElement), true);
  await page.locator("#stage .page-jump").focus();
  const added = await add("topic", "Harvest", id);
  await key(added).waitFor();
  assert.equal(await number(), "1 / 2");
  assert.equal(await page.locator("#stage .page-jump:focus").count(), 1);
});

test("Alt+Up finds a late topic entered through search, then a topic opened from the first page", async t => {
  const { page, id, ids, key, start, number, focused } = await branch(t, 28, { topics: 28 });
  await start();
  await page.locator("#search").fill("Fruit 27");
  await page.locator(`#search-pop .sp-opt[data-id="${ids[26]}"]`).click();
  await page.locator(`#stage .nucleus[data-id="${ids[26]}"]`).waitFor();
  await page.keyboard.press("Alt+ArrowUp");
  await page.locator(`#stage .nucleus[data-id="${id}"]`).waitFor();
  assert.equal(await number(), "3 / 3");
  assert.equal(await focused(), String(ids[26]));
  assert.ok(await key(ids[26]).evaluate(el => !!el.closest(".spot")));
  await page.keyboard.press("PageUp");
  await page.keyboard.press("PageUp");
  assert.equal(await number(), "1 / 3");
  await key(ids[1]).press("Enter");
  await page.locator(`#stage .nucleus[data-id="${ids[1]}"]`).waitFor();
  await page.keyboard.press("Alt+ArrowUp");
  assert.equal(await focused(), String(ids[1]));
  await page.keyboard.press("Enter");
  await page.locator(`#stage .nucleus[data-id="${ids[1]}"]`).waitFor();
});

test("returning through an animated map keeps the topic and keyboard together", async t => {
  const { page, id, ids, key, start, focused } = await branch(t, 6, { topics: 6, context: { reducedMotion: "no-preference" } });
  await start();
  await key(ids[1]).press("Enter");
  await page.locator(`#stage .nucleus[data-id="${ids[1]}"]`).waitFor();
  await page.locator(".departing").waitFor({ state: "detached" });
  await page.keyboard.press("Alt+ArrowUp");
  await key(id).waitFor();
  assert.equal(await focused(), String(ids[1]));
  await page.locator(".departing").waitFor({ state: "detached" });
  assert.equal(await focused(), String(ids[1]));
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), String(id));
});

const tall = { width: 390, height: 844 }, wide = { width: 844, height: 390 };
for (const n of [18, 20]) test(`turning a phone twice keeps the same six of ${n} notes until somebody navigates`, async t => {
  const { page, ids, start, number } = await branch(t, n, { phone: true });
  const flip = async (size, label) => {
    await page.setViewportSize(size);
    await until(async () => await number() === label, label);
    await until(async () => {
      const control = await page.locator("#stage .page-jump").boundingBox();
      return control && control.height >= 36 && control.y + control.height <= size.height;
    }, "page controls in reach after resize");
  };
  const visible = () => page.locator("#stage .mleaf").evaluateAll(els => els.map(el => Number(el.dataset.id)).sort((a, b) => a - b));
  const next = () => page.locator("#stage .topic-pages button:last-child").tap();
  const count = Math.ceil(n / 6);
  await start();
  await next();
  assert.deepEqual(await visible(), ids.slice(6, 12));
  await flip(wide, "1 / 2");
  await flip(tall, "2 / " + count);
  assert.deepEqual(await visible(), ids.slice(6, 12));
  await flip(wide, "1 / 2");
  await next();
  await until(async () => await number() === "2 / 2");
  assert.deepEqual(await visible(), ids.slice(12));
  await flip(tall, "3 / " + count);
  assert.deepEqual(await visible(), ids.slice(12, 18));
  if (n > 18) {
    await next();
    await flip(wide, "2 / 2");
    await flip(tall, "4 / 4");
    assert.deepEqual(await visible(), ids.slice(18));
  }
});

test("a partial page survives a turn even when the landscape view needs no pager", async t => {
  const { page, ids, key, start, number } = await branch(t, 8, { phone: true });
  await start();
  await page.locator("#stage .topic-pages button:last-child").tap();
  await key(ids[7]).waitFor();
  await page.setViewportSize(wide);
  await key(ids[0]).waitFor();
  assert.equal(await page.locator("#stage .page-jump").count(), 0);
  await page.setViewportSize(tall);
  await until(async () => await number() === "2 / 2");
  await key(ids[6]).waitFor();
  assert.equal(await page.locator("#stage .mleaf").count(), 2);
});

test("the keyboard can choose a new anchor while the phone is sideways", async t => {
  const { page, ids, start, key, number, focused } = await branch(t, 18, { phone: true });
  await start();
  await page.locator("#stage .mobile-pages [data-page='1']").tap();
  await page.setViewportSize(wide);
  await until(async () => await number() === "1 / 2");
  await key(ids[3]).press("Home");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), String(ids[1]));
  await page.setViewportSize(tall);
  await until(async () => await number() === "1 / 3");
  assert.equal(await focused(), String(ids[1]));
});

for (const [count, topics] of [[6, 0], [13, 0], [13, 1], [13, 2], [13, 13]]) test(`left and right follow the matching side with ${topics} topics and ${count - topics} notes`, async t => {
  const { page, start, id, ids, key, focused } = await branch(t, count, { topics });
  await start();
  await key(id).press("ArrowLeft");
  assert.equal(await focused(), String(ids[1]));
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), String(id));
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), String(ids[0]));
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), String(id));
  if (count < 13) return;
  await page.keyboard.press("PageDown");
  await key(id).press("ArrowLeft");
  assert.equal(await focused(), String(ids[12]), "a single card is still reachable");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await focused(), String(id));
});
