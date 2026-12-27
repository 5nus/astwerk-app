import assert from "node:assert/strict";
import { test } from "node:test";
import { astwerk, until } from "./page.mjs";

test("U09/UI-6: dashboard returns after the whiteboard", async (t) => {
  const { page, open } = await astwerk(t);
  await open("dashboard");
  const first = await page.locator("#view").innerText();
  for (const view of ["tree", "dashboard"]) await page.evaluate(async (view) => (await import("/core.js")).go(view), view);
  assert.equal(await page.locator("#view").innerText(), first);
});

test("UI-1/UI-5/U14: dialog pins project and freezes pending input", async (t) => {
  const { page, open, project, call } = await astwerk(t);
  const other = await call("POST", "/api/projects", { name: "Other" });
  await open();
  await page.evaluate(async (id) => {
    const { go, openDialog, html, actions } = await import("/core.js");
    await go("tree", null, id);
    openDialog(html`<input id="audit-input">${actions("Save")}`, false, () => new Promise(resolve => { window.finish = resolve; }));
    history.back();
  }, other.id);
  await until(() => page.url().includes("/p/" + project + "/"));
  await page.locator("#audit-input").fill("second");
  await page.locator("#dialog .primary").click();
  assert.equal(await page.evaluate(async () => (await import("/core.js")).S.data.project.id), other.id);
  assert.equal(await page.locator("#dialog form").evaluate(form => form.inert), true);
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#dialog").isVisible());
  await page.evaluate(() => window.finish(true));
  await until(() => page.evaluate(async () => (await import("/core.js")).S.data.project.id === Number(location.hash.split("/")[2])));
});

test("U01/UI-2: a restored draft survives reload and cannot cross a restore", async (t) => {
  const { page, open, call, project, items } = await astwerk(t);
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", body: "old" });
  await open();
  await page.evaluate(async (entry) => {
    const { draftOf, edit, keep } = await import("/entry/drafts.js");
    const draft = draftOf(entry);
    edit(draft, "body", "my draft");
    draft.error = "offline";
    keep(draft);
  }, entry);
  await page.reload();
  await until(() => page.evaluate(() => document.body.innerText.includes("Unsaved draft")));
  assert.equal((await items()).find(i => i.id === entry.id).body, "old");
});

test("UI-3: no automatic retry after conflicting folder edit", async (t) => {
  const { page, open } = await astwerk(t);
  await open();
  let writes = 0;
  await page.route("**/todos", route => { writes++; return route.fulfill({ status: 409, json: { error: "changed" } }); });
  await page.evaluate(async () => {
    const { todoSaver } = await import("/core.js");
    const save = todoSaver();
    const status = await save([{ op: "edit_folder", folder: "a", name: "b" }]).then(() => 200, error => error.status);
    if (status !== 409) throw new Error("Missing folder conflict: " + status);
  });
  assert.equal(writes, 1);
});

test("U06: a corrected field is saved after a validation refusal", async (t) => {
  const { page, open, project, call, items } = await astwerk(t);
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", kind: "source" });
  await open();
  await page.evaluate(async (entry) => {
    const { draftOf, edit, save } = await import("/entry/drafts.js");
    const draft = draftOf(entry);
    edit(draft, "url", "invalid");
    await save(draft);
    if (!draft.error) throw new Error("expected invalid address");
    edit(draft, "url", "https://example.org/");
    await save(draft);
  }, entry);
  assert.equal((await items()).find(item => item.id === entry.id).url, "https://example.org/");
});

test("U08: project navigation remains available in trash and archive", async (t) => {
  const { page, open } = await astwerk(t);
  await open();
  for (const view of ["trash", "archive"]) {
    await page.evaluate(async view => {
      document.body.classList.add("side-closed");
      await (await import("/core.js")).go(view);
    }, view);
    assert.ok(await page.locator('#top [data-act="toggle-side"]').isVisible());
  }
});

test("U10: two rapid activations create only one note", async (t) => {
  const { page, open, items } = await astwerk(t);
  await open("dashboard");
  const count = (await items()).length;
  await page.evaluate(async () => {
    const { ACTIONS } = await import("/core.js");
    await Promise.all([ACTIONS["dash-new"](), ACTIONS["dash-new"]()]);
  });
  assert.equal((await items()).length, count + 1);
});

test("U01: inactive project draft still guards leaving after reload", async (t) => {
  const { page, open, call, project } = await astwerk(t);
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", body: "old" });
  const other = await call("POST", "/api/projects", { name: "Other" });
  await open();
  await page.evaluate(async ({ entry, other }) => {
    const { draftOf, edit } = await import("/entry/drafts.js");
    const draft = draftOf(entry);
    draft.error = "offline";
    edit(draft, "body", "my draft");
    await (await import("/core.js")).go("tree", null, other.id);
  }, { entry, other });
  await page.reload();
  await page.waitForFunction(async () => !!(await import("/core.js")).S.data);
  await page.evaluate(async () => (await import("/entry/drafts.js")).recover());
  assert.equal(await page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
  assert.equal((await call("GET", `/api/projects/${project}`)).items.find(item => item.id === entry.id).body, "old");
});

test("U02: scratchpad keeps text on cancelled Escape and guards reload", async (t) => {
  const { page, open } = await astwerk(t);
  await open();
  await page.evaluate(async () => (await import("/rooms/scratchpad.js")).openScratchpad());
  const field = page.locator("#scratch-body");
  await field.fill("unsaved scratchpad");
  assert.equal(await page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
  let prompted = false;
  page.once("dialog", async dialog => { prompted = true; await dialog.dismiss(); });
  await page.keyboard.press("Escape");
  assert.ok(prompted);
  assert.ok(await field.isVisible());
  assert.equal(await field.inputValue(), "unsaved scratchpad");
});

test("U06: an invalid URL stays in the draft while valid body edits are saved", async t => {
  const { page, open, call, project, items } = await astwerk(t);
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", kind: "source" });
  await open();
  const left = await page.evaluate(async entry => {
    const { draftOf, edit, save } = await import("/entry/drafts.js");
    const draft = draftOf(entry);
    edit(draft, "url", "invalid");
    await save(draft);
    edit(draft, "body", "saved independently");
    await save(draft);
    return JSON.parse(sessionStorage.getItem(draft.key)).patch;
  }, entry);
  assert.deepEqual(left, { url: "invalid" });
  assert.equal((await items()).find(item => item.id === entry.id).body, "saved independently");
});

test("U07: all orphan drafts can be rescued after an unrelated dialog closes", async t => {
  const { page, open } = await astwerk(t);
  await open();
  await page.evaluate(async () => {
    const { scoped, openDialog, html } = await import("/core.js");
    const { recover } = await import("/entry/drafts.js");
    openDialog(html`<h2>Unrelated</h2>`);
    for (const id of [41, 42]) sessionStorage.setItem(scoped("astwerk:editor:9876:" + id + ":old"), JSON.stringify({
      generation: 0, patch: { body: "lost " + id }, previous: { body: "" },
    }));
    recover();
    await new Promise(resolve => setTimeout(resolve, 40));
    document.querySelector("#dialog").close();
  });
  const seen = [];
  for (let i = 0; i < 2; i++) {
    await until(async () => page.evaluate(seen => {
      const field = document.querySelector("#dialog[open] #rescue-text");
      return field && !seen.includes(field.value);
    }, seen));
    seen.push(await page.inputValue("#rescue-text"));
    await page.getByRole("button", { name: "Keep draft" }).click();
  }
  assert.deepEqual(seen.sort(), ["lost 41", "lost 42"]);
  assert.equal(await page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
});

test("U15: a restored generation gets a fresh editor without losing the previous draft", async t => {
  const { page, open, call, project } = await astwerk(t);
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", body: "stored" });
  await open();
  const result = await page.evaluate(async entry => {
    const { draftOf, edit, rescue } = await import("/entry/drafts.js");
    const { S } = await import("/core.js");
    const old = draftOf(entry);
    old.error = "offline";
    edit(old, "body", "older draft");
    S.data.generation = old.generation + 1;
    const fresh = draftOf({ ...entry, body: "restored" });
    rescue();
    return [fresh.base.body, fresh.patch, JSON.parse(sessionStorage.getItem(old.key)).patch.body];
  }, entry);
  assert.deepEqual(result, ["restored", {}, "older draft"]);
  await page.locator("#rescue-text").waitFor();
  assert.equal(await page.inputValue("#rescue-text"), "older draft");
});

test("U03: a lost temporary creation response leaves exactly one expiring entry", async t => {
  const { page, open, call, project } = await astwerk(t);
  await open();
  const url = `/api/projects/${project}/temporary`;
  await page.route("**" + url, async route => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await page.evaluate(async () => { (await import("/rooms/temporary.js")).addTemporaryDialog("temporary draft"); });
  await page.click("#tp-go");
  await page.locator("#dialog .error-box").waitFor();
  await page.unroute("**" + url);
  await page.click("#tp-go");
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await call("GET", url)).items.map(item => item.body), ["temporary draft"]);
});

test("U03: a lost temporary file response does not duplicate its attachment", async t => {
  const { page, open, call, project } = await astwerk(t);
  await open();
  const url = `/api/projects/${project}/temporary`;
  await page.route("**" + url + "/files?*", async route => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await page.evaluate(async () => { (await import("/rooms/temporary.js")).addTemporaryDialog(); });
  await page.locator("#tp-files").setInputFiles({ name: "test.txt", mimeType: "text/plain", buffer: Buffer.from("sample") });
  await page.click("#tp-go");
  await page.locator("#dialog .error-box").waitFor();
  await page.click("#tp-go");
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await call("GET", url)).items.map(item => item.fileName), ["test.txt"]);
});

test("U06: a correction typed before the rejected response arrives is retried", async t => {
  const { page, open, call, project, items } = await astwerk(t);
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", kind: "source" });
  await open();
  await page.evaluate(async entry => {
    const { draftOf, edit, save } = await import("/entry/drafts.js");
    const draft = draftOf(entry);
    edit(draft, "url", "invalid");
    const pending = save(draft);
    edit(draft, "url", "https://example.org/");
    await pending;
    await save(draft);
  }, entry);
  assert.equal((await items()).find(item => item.id === entry.id).url, "https://example.org/");
});
