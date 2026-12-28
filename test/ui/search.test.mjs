import assert from "node:assert/strict";
import test from "node:test";
import { astwerk } from "./page.mjs";

for (const phone of [false, true]) test(`search filters, quotes and all results on a ${phone ? "phone" : "desktop"}`, async t => {
  const { call, page, project, open } = await astwerk(t, { phone, language: "de" });
  const add = async (kind, title, parent = null) => (await call("POST", `/api/projects/${project}/items`, { kind, title, parent })).id;
  const house = await add("topic", "Haus"), office = await add("topic", "Büro");
  const home = await add("topic", "Kosten", house), work = await add("topic", "Kosten", office);
  const twins = [await add("topic", "Pläne", house), await add("topic", "Pläne", house)];
  await add("note", "Angebot Wohnung", home);
  await add("document", "Angebot Arbeit", work);
  for (const title of ["Rote Ampel", "Die rote Ampel steht", "Rote Ampeln", "Rote-Ampelphase", "Ampel rot"]) await add("note", title);
  for (let k = 1; k <= 75; k++) await add("note", "Prüfreihe " + k, home);
  await add("note", "Prüfreihe außerhalb", work);
  await open();
  const field = page.locator("#search"), hits = page.locator("#search-pop .sp-hit"), summary = page.locator(".sp-summary");
  const titles = () => hits.locator(".sp-title").allTextContents();
  await field.fill("Angebot");
  for (const select of ["#sp-within", "#sp-exclude"]) {
    const menu = page.locator(select);
    for (const id of twins) assert.equal(await menu.locator(`option[value="${id}"]`).first().textContent(), `Haus › Pläne · #${id}`);
    for (const [id, label] of [[home, "Haus › Kosten"], [work, "Büro › Kosten"]]) {
      assert.equal(await menu.locator(`option[value="${id}"]`).first().textContent(), label);
      await menu.selectOption(String(id));
      assert.ok((await summary.textContent()).includes(label));
      assert.deepEqual(await titles(), [(id === home) === (select === "#sp-within") ? "Angebot Wohnung" : "Angebot Arbeit"]);
    }
    await menu.selectOption("");
  }

  const notes = page.locator(".sp-chip[data-kind=note]");
  await notes.focus();
  const both = ["Angebot Arbeit", "Angebot Wohnung"];
  for (const [name, expected] of [["Notizen, Filter aus", both], ["nur Notizen", ["Angebot Wohnung"]], ["ohne Notizen", ["Angebot Arbeit"]]]) {
    assert.ok(await notes.evaluate(el => el === document.activeElement));
    assert.equal(await page.getByRole("button", { name, exact: true }).count(), 1);
    assert.deepEqual((await titles()).sort(), expected);
    await notes.press("Space");
  }
  assert.deepEqual((await titles()).sort(), both);
  await field.fill("„Rote Ampel“");
  assert.deepEqual((await titles()).sort(), ["Die rote Ampel steht", "Rote Ampel"]);
  await field.fill("Rote Ampel");
  assert.ok((await titles()).includes("Rote-Ampelphase"));
  assert.ok((await titles()).includes("Rote Ampeln"));

  await page.selectOption("#sp-within", String(home));
  await field.fill("Prüfreihe");
  assert.match(await summary.textContent(), /75 Treffer/);
  const initial = await hits.count();
  assert.ok(initial > 0 && initial < 75);
  const list = page.locator(".sp-results");
  for (let n = initial; n < 75; n = await hits.count()) {
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await hits.nth(n).waitFor({ state: "attached" });
  }
  const order = await titles();
  assert.equal(order.length, 75);
  assert.deepEqual(new Set(order), new Set(Array.from({ length: 75 }, (_, k) => "Prüfreihe " + (k + 1))));
  await field.fill("Wohnung");
  assert.equal(await hits.count(), 1);
  await field.fill("Prüfreihe");
  assert.ok(await hits.count() < 75);
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
  for (const title of order) {
    assert.equal(await page.locator(".sp-hit[aria-selected=true] .sp-title").textContent(), title);
    await field.press("ArrowDown");
  }
  assert.equal(await field.getAttribute("aria-activedescendant"), "opt-0");
  assert.deepEqual(await titles(), order);
  await field.press("ArrowUp");
  assert.equal(await hits.last().getAttribute("aria-selected"), "true");
  await page.locator("#sp-titles").check();
  assert.ok(await hits.count() < 75, "only the first screen is rendered after filtering");
  assert.equal(await hits.first().getAttribute("aria-selected"), "true");
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
});
