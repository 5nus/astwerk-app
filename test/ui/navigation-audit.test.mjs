import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

async function switches(t, change) {
  const { page, open, project, call } = await astwerk(t);
  await open("control/rules");
  await page.locator("#area-groups summary").click();
  assert.equal(await page.locator("#dialog[open], [data-act=areas-manage]").count(), 0);
  const toggles = page.locator('#area-groups [data-act="area-set"]');
  await toggles.first().waitFor();
  const names = () => toggles.evaluateAll(nodes => nodes.slice(0, 2).map(node => node.getAttribute("aria-label")));
  const before = await names(), attempts = [], statuses = [];
  let release, sent;
  const gate = new Promise(resolve => { release = resolve; }), first = new Promise(resolve => { sent = resolve; });
  await page.route("**/api/projects/*/review-request", async route => {
    const index = attempts.push({ ...route.request().postDataJSON(), url: route.request().url() });
    const answer = await route.fetch();
    statuses[index - 1] = answer.status();
    if (index === 1) { sent(); await gate; }
    await route.fulfill({ response: answer });
  });
  try {
    await toggles.nth(0).click();
    await first;
    await toggles.nth(1).click();
    if (change) await change({ page, project, call });
  } finally { release(); }
  await until(() => statuses.length === 2);
  await until(async () => (await names())[0] !== before[0]);
  return { page, project, call, before, names, attempts, statuses };
}

test("U17: two quick area changes carry the prior successful revision", async t => {
  const { page, before, names, attempts, statuses } = await switches(t);
  assert.deepEqual(statuses, [200, 200]);
  assert.ok(attempts[1].expected_revision > attempts[0].expected_revision);
  await until(async () => (await names())[1] !== before[1]);
  assert.doesNotMatch(await page.locator("#toast").innerText(), /changed/i);
  await page.reload();
  await page.locator("#area-groups summary").click();
  const after = await names();
  for (let i = 0; i < 2; i++) assert.notEqual(after[i], before[i]);
});

test("U17/K01: a third-party change is never silently adopted by the queued switch", async t => {
  const { page, project, call, attempts, statuses, before, names } = await switches(t, async ({ project, call }) => {
    await call("POST", "/api/projects/" + project + "/items", { title: "Keep parallel change", kind: "note" });
  });
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(attempts[1].expected_revision, attempts[0].expected_revision + 1);
  await until(async () => /changed/i.test(await page.locator("#toast").innerText()));
  assert.equal((await names())[1], before[1]);
  assert.ok((await call("GET", "/api/projects/" + project)).items.some(it => it.title === "Keep parallel change"));
});

for (const language of ["en", "de"]) test("U12: first steps fit a narrow phone, " + language, async t => {
  const { app, base, page } = await astwerk(t, { phone: true, start: true, language });
  fs.mkdirSync(path.join(app.dir, "app-konfiguration", ".cursor"), { recursive: true });
  await page.goto(base);
  await page.locator("#start .start-apps").waitFor();
  for (const width of [390, 320, 480, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const result = await page.locator("#start").evaluate(async sheet => {
      await document.fonts.ready;
      const { left, right } = sheet.getBoundingClientRect();
      return { overflow: sheet.scrollWidth - sheet.clientWidth, clipped: [...sheet.querySelectorAll("button, p, a")].filter(node => {
        const rect = node.getBoundingClientRect();
        return rect.width && (rect.left < left - 1 || rect.right > right + 1 || node.scrollWidth > node.clientWidth + 1);
      }).map(node => node.innerText.slice(0, 30)) };
    });
    assert.ok(result.overflow <= 1, JSON.stringify({ width, result }));
    assert.deepEqual(result.clipped, [], String(width));
  }
});

test("U13: long topic titles stay out of tabs and the side column stays on screen", async t => {
  const { page, project, call, open } = await astwerk(t);
  const title = "The influence of warm winters on flowering, pollination and yield of old apple varieties";
  const bad = [];
  for (const value of [title.slice(0, 20), title.slice(0, 50), title.slice(0, 70), "L".repeat(500)]) {
    const { id } = await call("POST", "/api/projects/" + project + "/items", { title: value, kind: "topic", parent: null });
    await open("topic/" + id);
    await page.locator(".tp-side").waitFor();
    for (const width of [1440, 1100, 900, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const issues = await page.evaluate(async () => {
        await document.fonts.ready;
        const nav = [...document.querySelectorAll('#top [data-act="view"]')].find(el => el.offsetParent)?.getBoundingClientRect();
        const outside = [...document.querySelectorAll("#view button,.tp-side")].filter(e => e.getBoundingClientRect().right > innerWidth + 1);
        const overlap = nav && [...document.querySelectorAll("#top-left *")].filter(node => {
          const box = node.getBoundingClientRect();
          return !node.children.length && box.width && box.bottom > nav.top && box.top < nav.bottom && box.right > nav.left + 1;
        });
        return [...outside, ...(overlap ?? [])].map(el => el.className.baseVal ?? el.className);
      });
      if (issues.length) bad.push({ length: value.length, width, issues });
    }
  }
  assert.deepEqual(bad, []);
});

const active = page => page.evaluate(() => {
  const node = document.activeElement;
  return node && node !== document.body && node.getClientRects().length && !node.closest('[inert], [hidden], #toast') ? node.dataset.act || node.id || node.localName : "";
});
async function dashboard(t) {
  const board = await astwerk(t);
  for (const title of ["One", "Two", "Three"]) await board.call("POST", "/api/projects/" + board.project + "/items", { title, kind: "note" });
  await board.open("dashboard");
  await board.page.locator('#view [data-act="open"]').first().focus();
  return board;
}

test("U16: keyboard focus returns to a surviving entry after deletion", async t => {
  const { page, items } = await dashboard(t), count = (await items()).length;
  await page.keyboard.press("Enter");
  await page.locator("#ed-title").waitFor();
  await page.locator('#editor [data-act="ed-menu"]').focus();
  await page.keyboard.press("Enter");
  await page.locator('#menu [data-act="item-delete"]').focus();
  await page.keyboard.press("Enter");
  await until(async () => (await items()).length === count - 1);
  await page.locator("#ed-title").waitFor({ state: "hidden" });
  await page.waitForFunction(() => !document.querySelector("#menu [data-act=item-delete]")?.offsetParent);
  await until(async () => (await active(page)) === "open", "focused on a remaining entry after deletion");
});

test("U16: closing a search command restores keyboard focus outside the vanished popup", async t => {
  const { page } = await dashboard(t);
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Scratchpad");
  await page.locator("#search-pop .sp-cmd").first().focus();
  await page.keyboard.press("Enter");
  await page.locator("#scratch-body:not([readonly])").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#scratch-body").waitFor({ state: "hidden" });
  await until(async () => !!await active(page), "focus restored after search command");
  assert.ok(["open", "search", "search-open"].includes(await active(page)), await active(page));
});

test("U01/U16: a rejected draft cannot be removed along with the entry", async t => {
  const { page, items } = await dashboard(t);
  await page.keyboard.press("Enter");
  await page.locator("#ed-title").waitFor();
  const id = await page.evaluate(async () => (await import("/core.js")).S.open);
  await page.locator("#ed-title").fill("x".repeat(501));
  await page.evaluate(async id => {
    const { ACTIONS } = await import("/core.js");
    await ACTIONS["item-delete"]({ dataset: { id } });
  }, id);
  assert.ok((await items()).some(entry => entry.id === id));
  assert.equal(await page.locator("#ed-title").inputValue(), "x".repeat(501));
  assert.match(await page.locator("#toast").innerText(), /draft/i);
  await page.locator("#ed-title").fill("Repaired title");
  await until(async () => (await items()).find(entry => entry.id === id)?.title === "Repaired title");
});

test("U01/P01: a pending deletion cannot adopt a new project revision after the reference check", async t => {
  const { page, items, call } = await dashboard(t);
  await page.keyboard.press("Enter");
  await page.locator("#ed-title").waitFor();
  const id = await page.evaluate(async () => (await import("/core.js")).S.open);
  const title = (await items()).find(entry => entry.id === id).title;
  let changed = false;
  await page.route("**/api/items/*/elsewhere", async route => {
    const response = await route.fetch();
    await call("PATCH", "/api/items/" + id, { title: "Different entry", previous: { title } });
    await page.evaluate(async () => (await import("/core.js")).reload());
    changed = true;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.evaluate(async id => {
    const { ACTIONS } = await import("/core.js");
    await ACTIONS["item-delete"]({ dataset: { id } });
  }, id);
  assert.equal(changed, true);
  assert.equal((await items()).find(entry => entry.id === id)?.title, "Different entry");
  assert.match(await page.locator("#toast").innerText(), /check|changed|review/i);
});

test("U01/P01: a branch cannot be removed while a child file still has unsaved text", async t => {
  const { page, call, open, items, project } = await astwerk(t);
  const { id } = await call("POST", "/api/projects/" + project + "/items", { title: "Branch", kind: "topic" });
  await open();
  await page.evaluate(async parent => {
    await (await import("/shell/add.js")).upload([new File(["first,second\nA,B"], "cells.csv", { type: "text/csv" })], parent);
  }, id);
  await page.locator('#editor [data-act="file-write"]').click();
  await page.locator("#ed-file").fill("first,second\nnew,draft");
  await page.evaluate(async id => (await import("/core.js")).remove(id), id);
  const after = await items();
  assert.ok(after.some(it => it.id === id));
  assert.ok(after.some(it => it.parent === id && it.fileName === "cells.csv"));
  assert.equal(await page.locator("#ed-file").inputValue(), "first,second\nnew,draft");
  assert.match(await page.locator("#toast").innerText(), /draft/i);
});

test("U16/P01: deleting a focused topic returns to the parent only after success", async t => {
  const { page, open, call, project, items } = await astwerk(t);
  const post = fields => call("POST", "/api/projects/" + project + "/items", { kind: "topic", ...fields });
  const root = await post({ title: "Main" }), leaf = await post({ parent: root.id, title: "Leaf" });
  await open("tree/" + leaf.id);
  const attempt = () => page.evaluate(async id => {
    const { ACTIONS, deletionBasis } = await import("/core.js");
    await import("/board/topics.js");
    await ACTIONS["topic-delete"]({ dataset: { id, ...deletionBasis(id) } });
  }, leaf.id);
  await page.route("**/api/items/*?expected_revision=*", route => route.fulfill({ status: 409, json: { error: "changed" } }), { times: 1 });
  await attempt();
  assert.ok(page.url().endsWith("/tree/" + leaf.id));
  assert.ok((await items()).some(({ id }) => id === leaf.id));
  await attempt();
  assert.ok(!(await items()).some(({ id }) => id === leaf.id));
  assert.ok(page.url().endsWith("/tree/" + root.id), page.url());
});

test("U16: an empty filter in the link dialog has an accessible status and Enter preserves it", async t => {
  const { page, items, project, call } = await dashboard(t);
  const target = (await items()).find(item => item.title === "One"), failures = [];
  page.on("console", message => { if (/invalid form control|not focusable/i.test(message.text())) failures.push(message.text()); });
  await page.evaluate(async id => {
    const { ACTIONS } = await import("/core.js");
    await import("/entry/links.js");
    void ACTIONS["manage-links"]({ dataset: { id } });
  }, target.id);
  const input = page.locator("#pick-filter");
  await input.fill("a missing entry");
  await input.press("Enter");
  await page.locator("#dialog[open]").waitFor();
  assert.deepEqual(failures, []);
  assert.match(await page.locator("#dialog").innerText(), /No matching entries/);
  assert.equal(await page.locator('#dialog [value="link"]').isDisabled(), true);
  assert.equal(await active(page), "pick-filter");
  await input.fill("Three");
  await page.locator('#pick-list .pick:visible input').first().check();
  await input.press("Enter");
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.ok((await call("GET", "/api/projects/" + project)).links.some(link => link.from === target.id));
});

test("U16/K01: a hidden choice in a filtered move dialog is never applied", async t => {
  const { page, call, project, items } = await dashboard(t);
  const from = (await items()).find(item => item.title === "One");
  const { id } = await call("POST", "/api/projects/" + project + "/items", { title: "Hidden destination", kind: "topic" });
  await page.evaluate(async id => {
    await (await import("/core.js")).reload();
    void (await import("/entry/menu.js")).moveItem(id);
  }, from.id);
  await page.locator('#pick-list [value="' + id + '"]').check();
  const input = page.locator("#pick-filter");
  await input.fill("another destination");
  await input.press("Enter");
  assert.ok(await page.locator("#dialog").isVisible());
  assert.equal((await items()).find(item => item.id === from.id).parent, from.parent);
  await input.clear();
  await page.locator('#pick-list [value="' + id + '"]').check();
  await input.press("Enter");
  await until(async () => (await items()).find(item => item.id === from.id).parent === id);
});
test("the first area goes straight to the configuration switches", async t => {
  const { page, open } = await astwerk(t);
  await open();
  await page.locator("#to-configure-areas").click();
  await page.locator("#area-groups[open] [data-act=area-set]").first().waitFor();
  assert.equal(await page.locator("#dialog[open]").count(), 0);
  assert.equal(await page.locator("#area-groups summary").evaluate(el => el === document.activeElement), true);
});
