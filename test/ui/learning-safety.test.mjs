import assert from "node:assert/strict";
import { test } from "node:test";
import { astwerk, until } from "./page.mjs";

async function setup(t) {
  const board = await astwerk(t), { page, open, project, call } = board;
  const url = "/api/projects/" + project, learning = url + "/learning";
  const add = title => call("POST", url + "/items", { title, kind: "note", body: "A chapter about " + title });
  const a = await add("Leaves"), b = await add("Flowers");
  const mark = (item, read = true, previous = null) => call("PUT", learning + "/read", { item, read, previous });
  const state = () => call("GET", learning);
  const old = await mark(a.id);
  await open("learn");
  await page.locator(".ln-step.read").waitFor();
  const menu = async name => {
    await page.locator('[data-act="learn-add"]').click();
    await page.locator('#menu [data-act="learn-' + name + '"]').click();
  };
  return { ...board, a, b, learning, mark, state, menu, old };
}

test("K01/X09: fresh progress after opening the reset dialog survives a stale confirmation", async t => {
  const { page, menu, mark, state, b, learning } = await setup(t);
  await menu("reset");
  const ok = page.locator('#dialog [value="go"]');
  await ok.waitFor();
  await mark(b.id);
  const current = await state(), response = page.waitForResponse(res => res.url().endsWith(learning + "/reset"));
  await ok.click();
  assert.equal((await response).status(), 409);
  assert.deepEqual(await state(), current);
  await until(async () => /changed/i.test(await page.locator("#toast, #dialog").allInnerTexts().then(v => v.join(" "))));
  if (await ok.isVisible()) await page.locator('#dialog [value="cancel"]').click();
  await until(async () => (await page.locator(".ln-step.read").count()) === 2);
  await menu("reset");
  await ok.click();
  await until(async () => !Object.keys((await state()).read).length);
});

test("X09/K01: a stale tab cannot clear a newer reading mark", async t => {
  const { page, a, old, mark, state, learning } = await setup(t);
  await mark(a.id, false, old.at);
  const later = await mark(a.id);
  assert.notEqual(later.at, old.at);
  const response = page.waitForResponse(res => res.url().endsWith(learning + "/read") && res.request().method() === "PUT");
  await page.locator(".ln-step.read [role=checkbox]").click();
  assert.equal((await response).status(), 409);
  assert.equal((await state()).read[a.id], later.at);
  await until(async () => /changed/i.test(await page.locator("#toast").innerText()));
});

test("X09/E7: name-only exports explain the missing identity and require a separate confirmation", async t => {
  const { page, call, menu, learning, mark, state, a, old } = await setup(t);
  const { key, format, ...legacy } = await call("GET", learning + "/export");
  await mark(a.id, false, old.at);
  const choose = async () => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), menu("import")]);
    await chooser.setFiles({ name: "old.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(legacy)) });
    await page.locator("#dialog[open]").waitFor();
  };
  await choose();
  assert.match(await page.locator("#dialog").innerText(), /project key|project ID/i);
  await page.keyboard.press("Escape");
  assert.deepEqual((await state()).read, {});
  await choose();
  await page.locator('#dialog [value="go"]').click();
  await until(async () => (await state()).read[a.id] === old.at);
});

test("K01/P01: a reset preview cannot silently adopt a later project revision", async t => {
  const { page, menu, state, call, project, a } = await setup(t);
  const old = await state();
  await page.route("**/api/projects/*/learning", async route => {
    await call("PATCH", "/api/items/" + a.id, { title: "Now another topic", previous: { title: "Leaves" } });
    await route.continue();
  }, { times: 1 });
  await menu("reset");
  await until(() => page.evaluate(() => document.querySelector("#dialog").open || /changed/i.test(document.querySelector("#toast").innerText)));
  assert.equal(await page.locator("#dialog").isVisible(), false);
  assert.deepEqual((await state()).read, old.read);
  assert.equal((await call("GET", "/api/projects/" + project)).items.find(item => item.id === a.id).title, "Now another topic");
});
