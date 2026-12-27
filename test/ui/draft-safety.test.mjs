import assert from "node:assert/strict";
import { test } from "node:test";
import { astwerk, until } from "./page.mjs";

async function editor(t, { clock = false } = {}) {
  const app = await astwerk(t);
  const { page, open, call, project, items } = app;
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Test", kind: "source", body: "before" });
  if (clock) {
    await page.clock.install({ time: new Date("2026-02-20T12:00Z") });
    await page.clock.pauseAt(new Date("2026-02-20T12:01Z"));
  }
  await open("dashboard");
  await page.evaluate(async entry => {
    const { draftOf, edit, save } = await import("/entry/drafts.js");
    const draft = draftOf(entry);
    window.testDraft = {
      draft, edit: (name, value) => edit(draft, name, value), save: () => save(draft),
      pending: () => JSON.parse(sessionStorage.getItem(draft.key))?.patch ?? {},
    };
  }, entry);
  return { ...app, entry, saved: async () => (await items()).find(item => item.id === entry.id) };
}

test("U06: two rejected fields never block a valid third field and can be corrected separately", async t => {
  const { page, saved } = await editor(t);
  const left = await page.evaluate(async () => {
    const { edit, save, pending } = window.testDraft;
    edit("title", "x".repeat(501));
    edit("url", "bad");
    edit("body", "saved independently");
    await save();
    return pending();
  });
  assert.equal((await saved()).body, "saved independently");
  assert.deepEqual(left, { title: "x".repeat(501), url: "bad" });
  const corrected = await page.evaluate(async () => {
    const { edit, save, pending } = window.testDraft;
    edit("url", "https://example.org/");
    await save();
    return pending();
  });
  assert.deepEqual(corrected, { title: "x".repeat(501) });
  assert.equal((await saved()).url, "https://example.org/");
  await page.evaluate(async () => { testDraft.edit("title", "Corrected"); await testDraft.save(); });
  assert.equal((await saved()).title, "Corrected");
  assert.deepEqual(await page.evaluate(() => testDraft.pending()), {});
});

test("U06: invalid text stays out of retries and can be corrected without losing the URL", async t => {
  const { page, saved } = await editor(t);
  await page.evaluate(async () => {
    testDraft.edit("body", "first\0last");
    testDraft.edit("url", "https://example.org/");
    await testDraft.save();
    testDraft.edit("title", "New title");
    await testDraft.save();
  });
  const current = await saved();
  assert.equal(current.body, "before");
  assert.equal(current.title, "New title");
  assert.equal(current.url, "https://example.org/");
  assert.deepEqual(await page.evaluate(() => testDraft.pending()), { body: "first\0last" });
});

test("U06/K01: an unclassified failure or conflict never splits the write automatically", async t => {
  const { page, saved } = await editor(t);
  let writes = 0;
  await page.route("**/api/items/*", route => {
    writes++;
    return route.fulfill({ status: 409, json: { error: "changed", details: { field: "url" } } });
  });
  await page.evaluate(async () => {
    testDraft.edit("body", "draft");
    testDraft.edit("url", "https://example.org/");
    await testDraft.save();
    testDraft.edit("body", "more");
    await testDraft.save();
  });
  assert.equal(writes, 1);
  assert.equal((await saved()).body, "before");
  assert.deepEqual(await page.evaluate(() => testDraft.pending()), { body: "more", url: "https://example.org/" });
});

test("U11: uninterrupted typing persists every four seconds and remembers the latest keystroke", async t => {
  const { page, saved } = await editor(t, { clock: true });
  for (let n = 1; n <= 61; n++) {
    await page.evaluate(n => testDraft.edit("body", String(n)), n);
    await page.clock.runFor(250);
    if (n % 16 === 0) {
      await page.evaluate(() => testDraft.draft.saving);
      assert.equal((await saved()).body, String(n));
    }
  }
  assert.equal(await page.evaluate(() => testDraft.pending().body), "61");
  await page.clock.runFor(600);
  await until(async () => (await saved()).body === "61");
});

for (const status of [500, 503]) test("U06: the latest text survives a single " + status, async t => {
  const { page, saved } = await editor(t, { clock: true });
  let blocked = true;
  await page.route("**/api/items/*", route => {
    if (!blocked) return route.continue();
    blocked = false;
    return route.fulfill({ status, json: { error: "later" } });
  });
  await page.evaluate(async () => {
    testDraft.edit("body", "first");
    await testDraft.save();
    testDraft.edit("body", "latest");
  });
  await page.clock.runFor(11_000);
  await page.evaluate(() => testDraft.draft.saving);
  assert.equal((await saved()).body, "latest");
});

async function resumed(t) {
  const app = await editor(t), { page, context, entry } = app;
  const key = await page.evaluate(() => {
    testDraft.draft.error = "offline";
    testDraft.edit("body", "my draft");
    return testDraft.draft.key;
  });
  const other = await context.newPage();
  await other.goto(page.url());
  await other.locator("#view > *:not(.waiting)").first().waitFor();
  const write = (previous, body) => other.evaluate(async ([id, previous, body]) => {
    const { api } = await import("/core.js");
    await api("PATCH", "/api/items/" + id, { previous: { body: previous }, body });
  }, [entry.id, previous, body]);
  const reload = async () => {
    await page.reload();
    await page.locator("#view > *:not(.waiting)").first().waitFor();
    await until(() => page.evaluate(() => document.body.innerText.includes("Unsaved draft")));
  };
  const show = async () => {
    await page.evaluate(async id => (await import("/parts.js")).openItem(id), entry.id);
    await page.locator("#ed-doc").waitFor();
  };
  return { ...app, key, write, show, reload };
}

test("U01/U15: keep a recovered conflict for review without covering a newer tab's text", async t => {
  const { page, write, show, reload, key, saved } = await resumed(t);
  await write("before", "newer board");
  await reload();
  await show();
  assert.equal(await page.locator("#ed-doc").innerText(), "newer board");
  assert.equal(await page.locator("#ed-body").evaluate(field => field.readOnly), true);
  await page.locator("#ed-review").click();
  await page.locator("#dialog pre").first().waitFor();
  assert.deepEqual(await page.locator("#dialog pre").allTextContents(), ["newer board", "my draft"]);
  await page.keyboard.press("Escape");
  assert.equal((await saved()).body, "newer board");
  assert.equal(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).patch.body, key), "my draft");
  await page.locator("#ed-review").click();
  await page.locator('#dialog [value="edit"]').click();
  await until(async () => await page.locator("#ed-doc").innerText() === "my draft");
  assert.equal(await page.locator("#ed-body").evaluate(field => field.readOnly), false);
  assert.equal((await saved()).body, "newer board");
});

test("U15: a late matching save after reload clears the cached draft before another edit", async t => {
  const { page, key, write, show, reload } = await resumed(t);
  await reload();
  await write("before", "my draft");
  await page.evaluate(async () => (await import("/core.js")).reload());
  await show();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), null);
  // An active URL field deliberately suspends repaint while somebody types.
  await page.locator("#ed-doc").focus();
  await write("my draft", "newer board");
  await page.evaluate(async () => (await import("/core.js")).reload());
  assert.equal(await page.locator("#ed-doc").innerText(), "newer board");
  assert.equal(await page.locator("#ed-review").count(), 0);
});

test("U15/K01: a third edit during review prevents overwrite even after explicit confirmation", async t => {
  const { page, key, write, show, reload, saved } = await resumed(t);
  await write("before", "second");
  await reload();
  await show();
  await page.locator("#ed-review").click();
  await page.locator("#dialog pre").first().waitFor();
  await write("second", "third");
  await page.locator('#dialog [value="save"]').click();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  await until(() => page.evaluate(() => document.querySelector("#toast")?.innerText.includes("changed")));
  assert.equal((await saved()).body, "third");
  assert.equal(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).patch.body, key), "my draft");
});

async function csvEditor(t, csv) {
  const own = await astwerk(t), { page, open, items } = own;
  await open();
  await page.evaluate(async csv => {
    await (await import("/shell/add.js")).upload([new File([csv], "mixed.csv", { type: "text/csv" })], null);
  }, csv);
  await page.locator('#editor [data-act="file-write"]').click();
  const field = page.locator("#ed-file");
  await field.waitFor();
  const entry = (await items()).find(item => item.fileName === "mixed.csv");
  const save = () => page.locator('#editor [data-act="file-save"]').click();
  return { ...own, field, entry, save };
}

test("F15/K01: an ambiguous CSV edit explains the line endings and never offers to overwrite", async t => {
  const original = 'id,text\r\n1,"first\nsecond"\r';
  const { page, items, entry, field, save } = await csvEditor(t, original);
  const next = await field.inputValue() + "2,new\n";
  await field.fill(next);
  await save();
  await until(async () => await page.locator("#dialog[open]").count() || /Mixed line endings/i.test(await page.locator("#toast").innerText()));
  assert.equal(await page.locator("#dialog[open]").count(), 0);
  assert.match(await page.locator("#toast").innerText(), /Mixed line endings/i);
  assert.equal(await field.inputValue(), next);
  assert.equal((await items()).find(item => item.id === entry.id).file, entry.file);
});

test("F15/K01: a file conflict requires confirmation and a third change always wins against the stale overwrite", async t => {
  const { page, call, entry, field, save } = await csvEditor(t, "a,b\r\n1,2\r\n");
  const url = "/api/items/" + entry.id + "/source";
  const update = (file, text) => call("PUT", url, { text, file });
  await field.fill("a,b\n1,mine\n");
  const other = await update(entry.file, "a,b\n1,other\n");
  await save();
  const overwrite = page.locator('#dialog [value="save"]');
  await overwrite.waitFor();
  await update(other.file, "a,b\n1,third\n");
  await overwrite.click();
  await until(async () => /changed/i.test(await page.locator("#toast").innerText()));
  assert.equal((await call("GET", url)).text, "a,b\n1,third\n");
  assert.equal(await field.inputValue(), "a,b\n1,mine\n");
  await save();
  await page.locator('#dialog [value="cancel"]').click();
  assert.equal((await call("GET", url)).text, "a,b\n1,third\n");
});

test("U01/F15: editing a Windows-1252 table warns about UTF-8 conversion before saving", async t => {
  const { page, open } = await astwerk(t);
  await open();
  await page.evaluate(async () => {
    const file = new File(["a,b\r\n1,K", Uint8Array.of(0xf6), "ln"], "legacy.csv", { type: "text/csv" });
    await (await import("/shell/add.js")).upload([file], null);
  });
  await page.locator('#editor [data-act="file-write"]').click();
  assert.equal(await page.locator("#ed-file").inputValue(), "a,b\n1,Köln");
  assert.match(await page.locator("#editor").innerText(), /Windows-1252.*UTF-8/i);
});

test("U01/U14: cancelling during a pending file save cannot lose later edits", async t => {
  const { page, field, save } = await csvEditor(t, "a,b\n1,2");
  let next, received;
  const gate = new Promise(resolve => { next = resolve; }), arrived = new Promise(resolve => { received = resolve; });
  await page.route("**/api/items/*/source", async route => {
    const res = await route.fetch();
    received();
    await gate;
    await route.fulfill({ response: res });
  }, { times: 1 });
  try {
    await field.fill("a,b\n1,saved");
    await save();
    await arrived;
    await field.fill("a,b\n1,later");
    await page.locator('#editor [data-act="file-discard"]').click();
    assert.equal(await field.count(), 1);
    assert.equal(await field.inputValue(), "a,b\n1,later");
  } finally { next(); }
  await until(() => page.evaluate(async () => {
    const { draftOf } = await import("/entry/drafts.js"), { S } = await import("/core.js");
    const { file } = draftOf(S.data.items.find(entry => entry.fileName === "mixed.csv"));
    return file?.base === "a,b\n1,saved" && !file.saving;
  }));
  await page.locator('#editor [data-act="file-save"]').waitFor();
  assert.equal(await field.inputValue(), "a,b\n1,later");
  page.once("dialog", dialog => dialog.dismiss());
  await page.locator('#editor [data-act="file-discard"]').click();
  assert.equal(await field.inputValue(), "a,b\n1,later");
});

async function contested(t) {
  const csv = await csvEditor(t, "a,b\n1,2");
  const { field, call, entry, save, page } = csv;
  const url = "/api/items/" + entry.id + "/source";
  await field.fill("a,b\n1,first draft");
  await call("PUT", url, { text: "a,b\n1,elsewhere", file: entry.file });
  await save();
  await page.locator('#dialog [value="discard"]').waitFor();
  const idle = async () => page.evaluate(async () => {
    const { S } = await import("/core.js"), { draftOf } = await import("/entry/drafts.js");
    const draft = draftOf(S.data.items.find(entry => entry.fileName === "mixed.csv"));
    await draft.file?.saving?.catch(() => {});
  });
  return { ...csv, idle, url };
}

test("U01/F15: each keystroke of an edited file is remembered before the next timer", async t => {
  const { page, entry, field } = await csvEditor(t, "a,b\n1,2");
  const current = await field.evaluate(async (field, entry) => {
    const { keyOf } = await import("/entry/drafts.js");
    field.value = "a,b\n1,my draft";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    return JSON.parse(sessionStorage.getItem(keyOf(entry)))?.file;
  }, entry);
  assert.equal(current?.text, "a,b\n1,my draft");
  assert.equal(current.file, entry.file);
});

test("U01/U14/K01: discarding one file draft cannot discard edits made while refreshing", async t => {
  const { field, page, project, idle, call, url } = await contested(t);
  let release, arrived;
  const gate = new Promise(resolve => { release = resolve; }), first = new Promise(resolve => { arrived = resolve; });
  await page.route("**/api/projects/" + project, async route => {
    arrived();
    await gate;
    await route.continue();
  }, { times: 1 });
  try {
    await page.locator('#dialog [value="discard"]').click();
    await first;
    await field.fill("a,b\n1,new draft");
  } finally { release(); }
  await idle();
  assert.equal(await field.count(), 1);
  assert.equal(await field.inputValue(), "a,b\n1,new draft");
  assert.equal((await call("GET", url)).text, "a,b\n1,elsewhere");
});

test("K01/P01: a failed file overwrite must not authorize the next draft to replace the other version", async t => {
  const { field, page, idle, call, url, save } = await contested(t);
  await page.route("**" + url, route => route.fulfill({ status: 503, json: { error: "Please retry" } }), { times: 1 });
  await page.locator('#dialog [value="save"]').click();
  await idle();
  assert.match(await page.locator("#toast").innerText(), /retry/i);
  await field.fill("a,b\n1,later");
  const status = page.waitForResponse(response => response.url().endsWith(url) && response.request().method() === "PUT");
  await save();
  assert.equal((await status).status(), 409);
  await page.locator('#dialog [value="cancel"]').click();
  assert.equal((await call("GET", url)).text, "a,b\n1,elsewhere");
  assert.equal(await field.inputValue(), "a,b\n1,later");
});

test("K01/U14: a file conflict shows both versions and opens with the safe choice", async t => {
  const { page, idle, url, field, call } = await contested(t);
  const review = await page.locator("#dialog").innerText();
  assert.match(review, /1,elsewhere/);
  assert.match(review, /1,first draft/);
  await page.keyboard.press("Enter");
  await idle();
  assert.equal((await call("GET", url)).text, "a,b\n1,elsewhere");
  assert.equal(await field.inputValue(), "a,b\n1,first draft");
});

test("U01/U14: a delayed file conflict never replaces a newer open dialog", async t => {
  const { page, field, entry, save, call } = await csvEditor(t, "a,b\n1,initial");
  const url = "/api/items/" + entry.id + "/source";
  await field.fill("a,b\n1,first draft");
  await call("PUT", url, { text: "a,b\n1,elsewhere", file: entry.file });
  let release, arrived;
  const gate = new Promise(resolve => { release = resolve; }), first = new Promise(resolve => { arrived = resolve; });
  await page.route("**" + url, async route => {
    if (route.request().method() === "GET") { arrived(); await gate; }
    await route.continue();
  });
  try {
    await save();
    await first;
    await page.evaluate(async () => {
      const { ask, html } = await import("/core.js");
      void ask("Next", html`<textarea id="next"></textarea>`, "Save", { save: () => true });
    });
    await page.locator("#next").fill("still typing");
  } finally { release(); }
  await until(() => page.evaluate(() => /changed/i.test(document.querySelector("#toast")?.innerText) || !document.querySelector("#next")));
  assert.equal(await page.locator("#next").count(), 1);
  assert.equal(await page.locator("#next").inputValue(), "still typing");
  assert.equal(await field.inputValue(), "a,b\n1,first draft");
  assert.equal((await call("GET", url)).text, "a,b\n1,elsewhere");
});

test("U01/U15/K01: inspecting a recovered file draft does not publish it when leaving", async t => {
  const { page, entry, field, call } = await csvEditor(t, "a,b\n1,initial");
  const url = "/api/items/" + entry.id + "/source";
  const saved = "a,b\n1,recovered";
  const seed = await page.evaluate(async ({ entry, saved }) => {
    const { keyOf } = await import("/entry/drafts.js"), { S } = await import("/core.js");
    return [keyOf(entry), JSON.stringify({ generation: S.data.generation, previous: {}, patch: {}, file: { text: saved, file: entry.file } })];
  }, { entry, saved });
  await page.addInitScript(([key, value]) => sessionStorage.setItem(key, value), seed);
  await page.reload();
  await page.locator("#view > *:not(.waiting)").first().waitFor();
  const show = () => page.evaluate(async id => (await import("/parts.js")).openItem(id), entry.id);
  await show();
  assert.equal(await field.inputValue(), saved);
  assert.match(await page.locator("#editor").innerText(), /Recovered file draft/);
  const writes = [];
  page.on("request", req => { if (req.url().endsWith(url) && req.method() === "PUT") writes.push(req.postDataJSON()); });
  await page.locator('#editor [data-act="close-editor"]').click();
  await field.waitFor({ state: "hidden" });
  await page.evaluate(async entry => {
    const { draftOf } = await import("/entry/drafts.js");
    await draftOf(entry).file?.saving;
  }, entry);
  assert.deepEqual(writes, []);
  assert.equal((await call("GET", url)).text, "a,b\n1,initial");
  await show();
  assert.equal(await field.inputValue(), saved);
  await page.locator('#editor [data-act="file-save"]').click();
  await field.waitFor({ state: "hidden" });
  assert.equal(writes.length, 1);
  assert.equal((await call("GET", url)).text, saved);
});
