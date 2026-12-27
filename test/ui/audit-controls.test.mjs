// M02 tests go through actual browser actions, checking the stored state as
// well as the visible result. Each assertion covers one audit fault.
import assert from "node:assert/strict";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

async function sheet(t, body = "Original") {
  const app = await astwerk(t, { context: { serviceWorkers: "block" } }), { page, open, project, call, items } = app;
  const entry = await call("POST", "/api/projects/" + project + "/items", { title: "Test", kind: "note", parent: null, body });
  await open("dashboard");
  const show = async () => {
    await page.locator('.dash [data-act="open"][data-id="' + entry.id + '"]').click();
    await page.locator("#ed-doc").waitFor();
  };
  await show();
  const type = async value => {
    await page.locator("#ed-doc").click();
    await page.locator("#ed-body").fill(value);
  };
  const path = "/api/items/" + entry.id;
  const saved = async () => (await items()).find(item => item.id === entry.id);
  return { ...app, entry, show, type, path, saved };
}

test("M02.1/U01: text actually typed before a refused write is recoverable after reload", async t => {
  const { page, type, saved, path, show } = await sheet(t);
  await page.route("**" + path, route => route.fulfill({ status: 409, json: { error: "Review required" } }));
  await type("Unsent text");
  await page.locator("#ed-review").waitFor();
  page.once("dialog", dialog => dialog.accept());
  await page.reload();
  await show();
  await page.locator("#ed-review").click();
  await page.locator("#dialog[open] pre").first().waitFor();
  assert.ok((await page.locator("#dialog pre").allTextContents()).includes("Unsent text"));
  assert.equal((await saved()).body, "Original");
});

test("M02.2/K01: a real conflicting edit shows both texts and does not publish the losing text", async t => {
  const { page, type, saved, path, call } = await sheet(t);
  let deliver;
  const gate = new Promise(resolve => { deliver = resolve; });
  await page.route("**" + path, async route => { await gate; await route.continue(); });
  const request = page.waitForRequest(req => req.method() === "PATCH" && req.url().endsWith(path));
  await type("My text");
  await request;
  try { await call("PATCH", path, { previous: { body: "Original" }, body: "Other text" }); }
  finally { deliver(); }
  await page.locator("#ed-review").click();
  await page.locator("#dialog[open] pre").first().waitFor();
  assert.deepEqual(await page.locator("#dialog pre").allTextContents(), ["Other text", "My text"]);
  await page.keyboard.press("Escape");
  assert.equal((await saved()).body, "Other text");
});

test("M02.3/U07: after deletion elsewhere, the last words can still be selected and kept", async t => {
  const { page, type, path, project, call, saved } = await sheet(t);
  const { rev } = await call("GET", "/api/projects/" + project + "/rev");
  await call("DELETE", path + "?expected_revision=" + rev);
  await type("Last words");
  await page.locator("#rescue-text").waitFor();
  assert.equal(await page.locator("#rescue-text").inputValue(), "Last words");
  await page.locator('#dialog [value="cancel"]').click();
  assert.equal(await saved(), undefined);
  assert.ok(await page.evaluate(() => Object.values(sessionStorage).some(value => value.includes("Last words"))));
});

test("M02.4/UI-4: simultaneous form submissions cause one post, one entry and one close", async t => {
  const { page, open, items } = await astwerk(t, { context: { serviceWorkers: "block" } });
  await open("dashboard");
  await page.keyboard.press("n");
  await page.locator("#nw-title").fill("Only once");
  let writes = 0;
  await page.route("**/api/projects/*/items", async route => { writes++; await route.continue(); });
  await page.locator("#dialog .primary").evaluate(button => { button.form.requestSubmit(button); button.form.requestSubmit(button); });
  await page.locator("#dialog[open]").waitFor({ state: "detached" });
  assert.equal(writes, 1);
  assert.equal((await items()).filter(i => i.title === "Only once").length, 1);

  // The receipt alone can prevent a second POST even when a dialog
  // invokes the save callback twice. Also check the form without a receipt.
  assert.deepEqual(await page.evaluate(async () => {
    const { ask } = await import("/core.js");
    let saves = 0, closes = 0;
    const result = ask("Confirm", "", "Save", { save: async () => { saves++; } });
    const dialog = document.querySelector("#dialog"), button = dialog.querySelector(".primary");
    const close = dialog.close.bind(dialog);
    dialog.close = value => { closes++; close(value); };
    try {
      button.form.requestSubmit(button);
      button.form.requestSubmit(button);
      return { confirmed: await result, saves, closes };
    } finally { delete dialog.close; }
  }), { confirmed: true, saves: 1, closes: 1 });
});

test("M02.5: undo in the deletion notice restores the exact entry", async t => {
  const { page, entry, saved } = await sheet(t);
  await page.locator('#editor [data-act="ed-menu"]').click();
  await page.locator('#menu [data-act="item-delete"]').click();
  await until(async () => !(await saved()), "deleted");
  await page.locator("#toast").getByRole("button", { name: "Undo" }).click();
  await until(async () => (await saved())?.body === entry.body, "restored in storage");
  await page.locator('.dash [data-act="open"][data-id="' + entry.id + '"]').waitFor();
});

test("M02.6: literal HTML is displayed as text, with Markdown emphasis still usable", async t => {
  const { page } = await sheet(t, 'Before <span id="literal-marker">literal</span> **after**');
  assert.equal(await page.locator("#ed-doc #literal-marker").count(), 0);
  assert.match(await page.locator("#ed-doc").innerText(), /<span id="literal-marker">literal<\/span>/);
  assert.equal(await page.locator("#ed-doc strong").innerText(), "after");
});

test("M02.7: unsupported link schemes stay inert while ordinary links keep their target", async t => {
  const { page } = await sheet(t, "[Local](file:///synthetic) [Safe](https://example.invalid/path) [Inert](javascript:void)");
  const doc = page.locator("#ed-doc");
  assert.match(await doc.innerText(), /Local.*Safe.*Inert/);
  assert.deepEqual(await doc.locator("a[href]").evaluateAll(as => as.map(a => a.getAttribute("href"))), ["https://example.invalid/path"]);
});

test("M02.8: ticking one Markdown checkbox never changes its neighbour or line endings", async t => {
  const body = "Heading\r\n\r\n- [ ] First\r\n- [ ] Second\r\n", { page, saved } = await sheet(t, body);
  await page.locator('#ed-doc input[data-task]').first().check();
  await until(async () => (await saved()).body !== body, "check mark stored");
  assert.equal((await saved()).body, body.replace("[ ] First", "[x] First"));
});
