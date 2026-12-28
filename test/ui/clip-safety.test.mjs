import assert from "node:assert/strict";
import test from "node:test";
import { astwerk, garden, until } from "./page.mjs";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+p5HVOQAAAABJRU5ErkJggg==";
async function share(own, input = {}, payload) {
  const { base, page } = own;
  const handover = "synthetic-handover";
  const values = { title: "Test", text: "Selected", ...input, ...(payload && { handover }) };
  await page.goto(base + "/#/clip?" + new URLSearchParams(values));
  await page.locator("#clip-text").waitFor();
  if (payload) {
    await page.evaluate(({ handover, payload }) => {
      window.postMessage({ type: "astwerk:handover", nonce: handover, payload }, location.origin);
    }, { handover, payload });
    await page.locator('#dialog [value="go"]:enabled').waitFor();
  }
  return () => page.locator('#dialog [value="go"]').click();
}

test("F01/F02: the bookmark and share dialog keep the full selection, note and heading", async t => {
  const own = await astwerk(t), { page, items } = own;
  const title = "A".repeat(499) + "🌳 long title", text = "B".repeat(3999) + "📎é".repeat(5100), comment = "C".repeat(4400) + " 42";
  const save = await share(own, { title, text }, { comment });
  const held = await page.evaluate(() => ["clip-title", "clip-text", "clip-comment"].map(id => document.getElementById(id).value));
  assert.equal(held[2].length, comment.length);
  assert.ok(held[1].includes(text));
  assert.ok(held[1].includes(title));
  assert.ok(held[0].isWellFormed() && held[0].length <= 500);
  await save();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  await until(async () => (await items()).some(entry => entry.body.includes(comment)));
  const entry = (await items()).find(entry => entry.body.includes(comment));
  assert.ok(entry.body.includes(text) && entry.body.includes(title));
  const script = await page.evaluate(async () => decodeURIComponent((await import("/shell/handed.js")).bookmarklet("https://example.invalid")));
  assert.doesNotMatch(script, /getSelection\(\)\).*slice/);
});

test("R2/U05: a clip in an earlier generation must not land under a reused destination", async t => {
  const own = await astwerk(t), { page, items } = own;
  const save = await share(own);
  const before = await items();
  await page.locator("#dialog form").evaluate(form => { form.dataset.generation = "778"; });
  await save();
  await until(async () => await page.locator("#dialog .error-box").count() || (await items()).length > before.length);
  assert.equal((await items()).length, before.length);
  assert.equal(await page.locator("#clip-text").inputValue(), "Selected");
  assert.match(await page.locator("#dialog .error-box").innerText(), /restored|reload/i);
});

for (const screenshot of [false, true]) test("U03/R2: the selected project, topic and " + (screenshot ? "screenshot" : "selection") + " survive a lost reply", async t => {
  const own = await astwerk(t), { page, items, call } = own;
  const { id } = await call("POST", "/api/projects", { name: "Other" });
  const target = await call("POST", `/api/projects/${id}/items`, { title: "Other topic", kind: "topic" });
  const save = await share(own, {}, screenshot ? { image, comment: "clip note" } : undefined);
  await page.locator("#clip-project").selectOption(String(id));
  await page.locator("#clip-parent").selectOption(String(target.id));
  let dropped = false;
  await page.route("**/api/**", async route => {
    const req = route.request();
    if (dropped || !["POST", "PATCH"].includes(req.method()) || !/\/(items|clips|files)(?:[?\/]|$)/.test(req.url())) return route.continue();
    const res = await route.fetch();
    assert.equal(res.status(), 200);
    dropped = true;
    return route.abort();
  });
  await save();
  await until(() => dropped);
  await page.locator("#dialog[open]").waitFor();
  assert.equal(await page.locator("#clip-project").inputValue(), String(id));
  assert.equal(await page.locator("#clip-parent").inputValue(), String(target.id));
  const saved = () => items(id).then(list => list.filter(entry => entry.parent === target.id));
  assert.equal((await saved())[0].title, "Test");
  await save();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.equal((await saved()).length, 1);
  assert.equal((await saved())[0].body, screenshot ? "Selected\n\nclip note" : "Selected");
  assert.equal(!!(await saved())[0].file, screenshot);
  assert.equal((await items()).some(entry => entry.title === "Test"), false);
});

test("U03/F01: an invalid clip cannot create an orphan screenshot or an empty first project", async t => {
  const own = await astwerk(t, { start: true }), { page, call } = own;
  const save = await share(own, {}, { image });
  await page.locator("#clip-comment").fill("a".repeat(1_000_001));
  await save();
  await until(async () => (await call("GET", "/api/projects")).length || await page.locator("#dialog .error-box").count());
  assert.equal((await call("GET", "/api/projects")).length, 0);
  assert.equal((await page.locator("#clip-comment").inputValue()).length, 1_000_001);
  await page.locator("#clip-comment").fill("corrected");
  await save();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  const [first] = await call("GET", "/api/projects");
  const [entry] = await own.items(first.id);
  assert.equal(entry.body, "Selected\n\ncorrected");
  assert.ok(entry.file);
});

test("F01/F03: an article never pretends that a partial code block or oversized page is complete", async t => {
  const { page, open } = await astwerk(t);
  await open();
  const result = await page.evaluate(async () => {
    const { extractArticle } = await import("/core/article.js"), read = source => extractArticle(source, "https://example.invalid/");
    const intro = "<p>" + "Article. ".repeat(30) + "</p>";
    const code = read(intro + "<pre>" + "a".repeat(20_001) + "📎 The end</pre>");
    const long = read(intro + "long ".repeat(41_000));
    const broken = read(intro + "text ".repeat(800_000));
    const symbol = read(intro + "<p>" + "x".repeat(5999) + "📎 text</p>");
    return [code.markdown.includes("📎 The end"), long.incomplete, broken.incomplete, symbol.markdown.isWellFormed()];
  });
  assert.deepEqual(result, [true, true, true, true]);
});

test("U01/F01: a failed session storage write does not hide an incoming share", async t => {
  const own = await astwerk(t);
  await own.context.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "astwerk:clip") throw new DOMException("full", "QuotaExceededError");
      return write.call(this, key, value);
    };
  });
  await own.page.goto(own.base + "/#/clip?text=Fresh");
  await own.page.locator("#view > *:not(.waiting)").first().waitFor();
  await own.page.locator("#clip-text").waitFor({ timeout: 1500 });
  assert.equal(await own.page.locator("#clip-text").inputValue(), "Fresh");
});

test("P01/U03: duplicate project names in a handoff identify their destination", async t => {
  const own = await astwerk(t), { page, project, call } = own;
  const { id } = await call("POST", "/api/projects", { name: "Garden" });
  await share(own);
  const options = await page.locator("#clip-project option").allTextContents();
  assert.ok(options.some(value => value.includes("#" + project)));
  assert.ok(options.some(value => value.includes("#" + id)));
});

test("F01: a shared URL beyond the limit stays visible for correction", async t => {
  const own = await astwerk(t), { page, items } = own;
  const url = "https://example.invalid/" + "u".repeat(2200);
  const save = await share(own, { url });
  const before = await items();
  await save();
  await page.locator("#dialog .error-box").waitFor();
  assert.equal((await items()).length, before.length);
  assert.equal(await page.locator("#clip-url").count(), 1);
  assert.equal(await page.locator("#clip-url").inputValue(), url);
  await page.locator("#clip-url").fill("https://example.invalid/");
  await save();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.equal((await items()).find(item => item.title === "Test").url, "https://example.invalid/");
});
