// The control center: long texts that nobody loses, the keys, and the review.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { openWorkspace } from "../../src/server/workspace.mjs";
import { astwerk, until } from "./page.mjs";

const LONG = Array.from({ length: 14 }, (_, k) => `## Part ${k + 1}\n\n${`Sentence ${k + 1} about the project. `.repeat(28)}`).join("\n\n");

/** A page of the control center; `vision` is what the project starts with. */
async function center(t, { section = "vision", vision = "", oldDraft, ...more } = {}) {
  const own = await astwerk(t, more), { page, call, base } = own, { id } = await call("POST", "/api/projects", { name: "Archive" }), url = `/api/projects/${id}/context/vision`;
  const read = async () => (await call("GET", url)).vision, write = async (text) => call("PUT", url, { vision: text, expected_revision: (await call("GET", url)).revision, confirmed: true });
  const add = (title, fields = {}) => call("POST", `/api/projects/${id}/items`, { kind: "note", title, ...fields }), act = (name) => page.locator(`.cc [data-act="${name}"]`), command = (name) => page.locator(`[data-command="${name}"]`);
  const open = async (name = section) => { await page.goto(`${base}/#/p/${id}/control/${name}`); await page.locator(`.cc[data-section="${name || "overview"}"] .cc-body > *`).first().waitFor(); };
  const tab = (name) => page.locator(`.cc-tabs [data-section="${name}"]`), field = page.locator(".cc-write"), text = page.locator(".cc-doc .cc-prose").last(), meta = page.locator(".cc-doc-meta");
  /** The page takes over what has changed, as after every change of its own. Left alone it waits until nobody is typing. */
  const seen = () => page.evaluate(async () => { const { reload } = await import("/core.js"); await reload(); });
  if (vision) await write(vision);
  if (oldDraft) await page.addInitScript(({ id, oldDraft }) => localStorage.setItem("astwerk:rules-draft:" + id, oldDraft), { id, oldDraft });
  await open();
  return { ...own, id, read, write, add, act, command, open, tab, field, text, meta, seen, main: page.locator(".cc") };
}
const focused = (page) => page.evaluate(() => document.activeElement.id);
/** A room as the whiteboard would lay it out, drawn again with `show()`. */
const room = (page, key) => page.evaluate(async (key) => {
  const { reviewRoom } = await import("/control/review.js"), el = Object.assign(document.createElement("div"), { id: "room", className: "library" });
  el.style = "position: fixed; inset: 0; z-index: 99; overflow: auto";
  document.body.append(el);
  window.show = () => reviewRoom(el, key);
  await window.show();
}, key);

test("a draft of the vision outlives drawings, other views and changes from outside", async (t) => {
  const { page, id, base, act, add, field, text, meta, seen, read, tab } = await center(t, { vision: "Old text." });
  await page.keyboard.press("e");
  await until(async () => await focused(page) === "cc-write-vision");
  await field.fill("New text, ");
  await field.press("End");
  await page.keyboard.type("typed");
  await add("From outside");
  await seen();
  await page.keyboard.type(" on");
  assert.deepEqual([await field.inputValue(), await focused(page)], ["New text, typed on", "cc-write-vision"]);
  assert.match(await meta.textContent(), /^4 words · 1 min read · Unsaved changes$/, "the words are counted while somebody types");
  await tab("rules").click();
  await page.goto(`${base}/#/p/${id}/dashboard`);
  await page.locator(".cc").waitFor({ state: "detached" });
  await page.goto(`${base}/#/p/${id}/control/vision`);
  assert.equal(await field.inputValue(), "New text, typed on");
  await field.press("Escape");
  assert.equal((await text.textContent()).trim(), "New text, typed on");
  assert.equal(await page.evaluate(() => !dispatchEvent(new Event("beforeunload", { cancelable: true }))), true, "the browser asks before the draft is lost");
  await act("cc-edit").first().click();
  await field.press("Control+Enter");
  await page.locator(".cc-savebar").waitFor({ state: "detached" });
  assert.equal(await read(), "New text, typed on", "a change elsewhere in the project is no conflict");
  assert.match(await meta.textContent(), /changed today at \d+:\d\d.* by You$/);
});

for (const move of [false, true]) test(`pressing E while the vision loads ${move ? "respects a later focus change" : "focuses the editor when ready"}`, async t => {
  const { page, open, field, tab } = await center(t, { section: "work", vision: "Old text." });
  const gate = Promise.withResolvers();
  await page.route(/\/context\/vision$/, async route => { await gate.promise; await route.continue(); }, { times: 1 });
  try {
    await open("vision");
    await page.locator('.cc-body > [role="status"]').waitFor();
    await page.keyboard.press("e");
    if (move) await tab("rules").focus();
  } finally { gate.resolve(); }
  await field.waitFor();
  assert.equal(await (move ? tab("rules") : field).evaluate(el => el === document.activeElement), true);
  if (!move) {
    await page.keyboard.type("!");
    assert.equal(await field.inputValue(), "!Old text.");
  }
});

test("a conflict shows both versions until somebody decides", async (t) => {
  const { page, act, field, text, write, seen, read } = await center(t, { vision: "Old." }), conflict = page.locator(".cc-conflict");
  const mine = async (words, theirs) => {
    await act("cc-edit").first().click();
    await field.fill(words);
    await write(theirs);
    await seen();
    await field.press("Control+s");
    await conflict.waitFor();
  };
  await mine("Mine.", "**Theirs.**");
  await conflict.locator("summary").click();
  assert.deepEqual([(await conflict.locator("strong").textContent()), await field.inputValue(), await read()], ["Theirs.", "Mine.", "**Theirs.**"]);
  await act("cc-take-theirs").click();
  assert.equal((await text.textContent()).trim(), "Theirs.");
  await mine("Mine again.", "Theirs again.");
  await conflict.locator('[data-act="cc-save"]').click();
  await conflict.waitFor({ state: "detached" });
  await until(async () => await read() === "Mine again.");
  assert.equal(await page.locator(".cc-savebar").count(), 0);
});

test("a lost answer is no conflict, and what was taken back is no draft", async (t) => {
  const { page, act, field, text, read, write, seen, meta } = await center(t, { vision: "Old.", context: { serviceWorkers: "block" } });
  let writes = 0;
  const saving = request => request.method() === "PUT" && request.url().endsWith("/context/vision");
  await page.route(/context\/vision$/, async route => {
    if (!saving(route.request()) || ++writes > 1) return route.fallback();
    assert.ok((await route.fetch()).ok());
    await route.abort();
  });
  await act("cc-edit").first().click();
  await field.fill("New.");
  const failed = page.waitForEvent("requestfailed", saving);
  await page.locator('.cc-savebar [data-act="cc-save"]').click();
  await failed;
  // The automatic refresh may already have noticed the stored copy and removed the save bar.
  await until(() => field.isEditable());
  await field.press("Control+s");
  await page.locator(".cc-savebar").waitFor({ state: "detached" });
  assert.equal(await read(), "New.");
  assert.equal(writes, 1, "retrying an accepted change needs no second write");
  assert.equal(await page.locator(".cc-conflict").count(), 0);
  await act("cc-edit").first().click();
  await field.press("End");
  await page.keyboard.type("x");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await write("From outside.");
  await seen();
  await until(async () => (await text.textContent()).trim() === "From outside.", "the stored text");
  assert.doesNotMatch(await meta.textContent(), /Unsaved/);
});

test("working rules are versioned in the project and concurrent edits are reconciled", async (t) => {
  const { page, context, act, field, text, meta, id, call, project } = await center(t, { section: "rules" }), other = await context.newPage();
  const url = `/api/projects/${id}/context/rules`, read = () => call("GET", url);
  await other.goto(page.url());
  await other.locator(".cc-starts").waitFor();
  assert.deepEqual(await page.locator(".cc-start b").allTextContents(), ["Start blank", "Software development", "Academic work", "Research"]);
  await page.locator('[data-template="software"]').click();
  assert.match(await field.inputValue(), /^## How we work\n/);
  await field.fill("Rule one");
  assert.equal((await read()).body, "");
  await field.press("Control+s");
  await until(async () => (await read()).body === "Rule one");
  await other.locator(".cc-prose p").waitFor();
  assert.equal((await other.locator(".cc-prose").textContent()).trim(), "Rule one");
  await page.reload();
  assert.equal((await text.textContent()).trim(), "Rule one");
  assert.doesNotMatch(await meta.textContent(), /Draft in this browser/);
  assert.equal((await call("GET", `/api/projects/${project}/context/rules`)).body, "");
  await act("cc-edit").first().click();
  await field.fill("My changes");
  await call("PUT", url, { body: "Second author", expected_revision: (await read()).revision });
  await field.press("Control+s");
  await page.locator(".cc-conflict").waitFor();
  assert.equal((await read()).body, "Second author");
  assert.equal(await field.inputValue(), "My changes");
  await act("cc-take-theirs").click();
  await act("cc-edit").first().click();
  await field.fill("");
  await field.press("Escape");
  await act("cc-save").click();
  await page.locator(".cc-starts").waitFor();
  assert.equal((await read()).version, 3);
  assert.equal((await read()).body, "");
});

test("legacy rule suggestions show hidden characters and require a clean draft even for keyboard saves", async t => {
  const { page, app, act, field, id, call, open } = await center(t, { section: "rules" });
  const url = "/api/projects/" + id + "/context/rules", read = () => call("GET", url);
  const old = "Kurz schreiben.\u{E0041}\u{E0042}\u{E0043}\r@override titles\r";
  const db = openWorkspace(app.dir);
  try {
    db.write(() => {
      db.run("INSERT INTO work_rules VALUES (?,?,?,?)", id, 1, 5, old);
      db.touch(id, "App", "Vorschlag");
    });
  } finally { db.close(); }
  await open();
  const marked = page.locator(".cc-conflict pre");
  assert.match(await marked.textContent(), /U\+E0041.*U\+E0042.*U\+E0043/);
  await act("cc-inspect-rules").click();
  assert.match(await marked.textContent(), /U\+E0041/);
  assert.equal(await act("cc-save").isDisabled(), true);
  await field.press("Control+s");
  assert.equal((await read()).version, 0);
  await act("cc-clean-rules").click();
  assert.equal(await field.inputValue(), "Kurz schreiben.\n@override titles\n");
  await page.locator(".cc-conventions summary").click();
  assert.match(await page.locator('.cc-conventions li:has([data-key="titles"])').innerText(), /Replaced/);
  await act("cc-save").click();
  await page.locator(".cc-savebar").waitFor({ state: "detached" });
  const active = await read();
  assert.equal(active.body, "Kurz schreiben.\n@override titles\n");
  assert.equal(active.proposal, undefined);
});

test("old local drafts and suggestions remain private until reviewed and saved", async t => {
  const old = "## Gliederung\nProblem · Lösung · Beleg";
  const { page, base, act, field, id, call, seen, open } = await center(t, { section: "rules", oldDraft: old });
  const url = `/api/projects/${id}/context/rules`, read = () => call("GET", url);
  await act("cc-inspect-rules").click();
  assert.equal(await field.inputValue(), old);
  assert.equal((await read()).version, 0);
  await page.locator(".cc-conventions summary").click();
  const outline = page.locator('.cc-conventions [data-key="outline"]');
  assert.match(await page.locator(".cc-conventions li").first().innerText(), /Write in connected paragraphs/);
  assert.equal(await page.locator(".cc-conventions li small").count(), 8);
  assert.match(await page.locator(".cc-conventions li").first().innerText(), /Replaced/);
  await outline.click();
  assert.match(await field.inputValue(), /@keep outline/);
  assert.doesNotMatch(await page.locator(".cc-conventions li").first().innerText(), /Replaced/);
  await outline.click();
  assert.equal(await field.inputValue(), old);
  await act("cc-save").click();
  await page.locator(".cc-savebar").waitFor({ state: "detached" });
  assert.equal((await read()).body, old);
  assert.equal(await page.evaluate(id => localStorage.getItem("astwerk:rules-draft:" + id), id), "");
  const client = new Client({ name: "Reviewer", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
  t.after(() => client.close());
  for (const accept of [false, true]) {
    const proposed = await client.callTool({ name: "update_work_rules", arguments: { project: id, expected_revision: (await read()).revision, body: "Short answers in German." } });
    assert.ok(!proposed.isError, proposed.content[0].text);
    await seen();
    await open("");
    await page.locator('.cc-steps [data-key="proposal"] button').click();
    await page.locator(".cc-conflict pre").waitFor();
    assert.equal((await read()).body, old);
    if (!accept) {
      await act("cc-reject-rules").click();
      await page.locator(".cc-conflict").waitFor({ state: "detached" });
      assert.equal((await read()).body, old);
    } else {
      await act("cc-inspect-rules").click();
      await field.fill("Short answers in German. Include citations.");
      await page.getByRole("button", { name: "Save and activate" }).click();
      await page.locator(".cc-savebar").waitFor({ state: "detached" });
      assert.equal((await read()).body, "Short answers in German. Include citations.");
    }
    assert.equal((await read()).proposal, undefined);
  }
});

test("keys go through the sections, and only a plain E begins to write", async (t) => {
  const { page, add, tab, field, main, open } = await center(t, { section: "", vision: "Text." }), section = () => main.getAttribute("data-section");
  await add("A note gives the project a journal");
  await tab("diary").waitFor();
  await tab("overview").focus();
  for (const [key, to] of [["ArrowRight", "diary"], ["ArrowRight", "vision"], ["End", "rules"], ["ArrowRight", "overview"], ["ArrowLeft", "rules"], ["Home", "overview"]]) {
    await page.keyboard.press(key);
    await until(async () => await section() === to, `at ${to}`);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.section), to);
  }
  await page.keyboard.press("e");
  assert.equal(await field.count(), 0, "not in the overview");
  await open("vision");
  await page.keyboard.press("Control+e");
  assert.equal(await field.count(), 0);
  await page.keyboard.press("E");
  await field.waitFor();
  await page.keyboard.type("e");
  assert.match(await field.inputValue(), /e/);
});

test("scrolling through a long open draft survives updates to the outline", async t => {
  const { page, act, main, field } = await center(t, { vision: LONG });
  await act("cc-edit").first().click();
  await field.waitFor();
  const top = await main.evaluate(el => (el.scrollTop = Math.round(el.scrollHeight * .65)));
  assert.ok(top > 1000);
  await page.waitForFunction(() => /Part (?:[6-9]|1\d)$/.test(document.querySelector('.cc-toc-item[aria-current="location"]')?.textContent));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await main.evaluate(el => el.scrollTop), top);
  await field.press("Control+End");
  await field.press("Enter");
  await field.press("Enter");
  assert.ok(await field.evaluate(el => el.scrollHeight <= el.clientHeight && el.value.endsWith("\n\n")));
});

test("the outline of a long text follows, leads to its sections and stays closed", async (t) => {
  const { page, act, add, field, main, seen, write } = await center(t, { vision: LONG }), outline = page.locator(".cc-toc"), part = (n) => outline.locator(`.cc-toc-item:text-is("Part ${n}")`), current = () => outline.locator('[aria-current="location"]').textContent();
  const below = (selector) => page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest(".cc").getBoundingClientRect().top));
  await part(9).click();
  assert.equal(await below(".cc-doc-main h2:nth-of-type(9)"), 24);
  await until(async () => await current() === "Part 9");
  await main.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await until(async () => await current() === "Part 14", "the last one at the very end");
  await act("cc-edit").first().click();
  await field.fill(`${LONG}\n\nMine.`);
  await write("Theirs.");
  await field.press("Control+s");
  await page.locator(".cc-conflict").waitFor();
  await page.keyboard.press("Escape");
  await part(9).click();
  assert.equal(await below(".cc-doc-main h2:nth-of-type(9)"), 24, "also below a conflict");
  await outline.locator("summary").click();
  await add("From outside");
  await seen();
  assert.equal(await outline.evaluate((el) => el.open), false);
  await act("cc-edit").first().click();
  await page.setViewportSize({ width: 620, height: 900 });
  // The viewport can change before ResizeObserver has fitted the new lines.
  await page.waitForFunction(() => {
    const field = document.querySelector(".cc-write");
    return innerWidth === 620 && field?.clientHeight > 0 && field.scrollHeight <= field.clientHeight;
  }, null, { timeout: 1500 });
});

test("a vision that could not be loaded is asked for again", async (t) => {
  const { page, tab, text } = await center(t, { section: "rules", vision: "Here." });
  let broken = true;
  await page.route(/context\/vision$/, (route) => (broken ? route.abort() : route.fallback()));
  await tab("vision").click();
  await page.locator(".error-box").waitFor();
  broken = false;
  await tab("rules").click();
  await tab("vision").click();
  await text.waitFor();
  assert.equal((await text.textContent()).trim(), "Here.");
});

test("the overview says what is there, what waits and what comes next", async (t) => {
  const { page, call, id, act, add, field, seen, write } = await center(t, { section: "" }), steps = page.locator(".cc-step b"), lead = page.locator(".cc-lead-text");
  await page.locator(".cc-lead.empty").waitFor();
  assert.deepEqual(await steps.allTextContents(), ["Describe what the project should become", "Set working rules"]);
  const [{ id: offers }, { id: tender }] = [await add("Offers", { kind: "task" }), await add("Tender", { kind: "task" })];
  await call("POST", "/api/links", { from: offers, to: tender, relation: "blocks" });
  await seen();
  await page.locator(".cc-waits").waitFor();
  assert.equal(await page.locator(".cc-waits").textContent(), "waiting for “Offers”");
  assert.ok((await steps.allTextContents()).includes("Finish “Offers”"));
  await act("cc-edit-in").click();
  await until(async () => await focused(page) === "cc-write-vision");
  assert.equal(await field.inputValue(), "");
  await write("- **First**\n- Second");
  await page.goto(page.url().replace("/vision", ""));
  await until(async () => await lead.textContent() === "First Second", "plain words");
});

test("on a phone the journal follows progress before the open tasks", async t => {
  const { page, add, open } = await center(t, { phone: true, vision: "Keep it legible." });
  await add("Find out the year", { kind: "task" });
  await open("");
  const heading = id => page.locator("#cc-" + id).boundingBox();
  const progress = await heading("progress"), book = await page.locator(".folio").boundingBox(), tasks = await heading("open");
  assert.ok(progress.y < book.y && book.y + book.height <= tasks.y, "journal is between progress and what is to be done");
  await page.locator(".binding").tap();
  await page.locator(".cc[data-section=diary] .diary-empty").waitFor();
});

test("everything fits a phone, and the open section is in view", async (t) => {
  const { page, open, main } = await center(t, { phone: true, section: "", vision: `${LONG}\n\n| ${"wide | ".repeat(12)}\n|${"---|".repeat(12)}\n\n${"Donaudampfschifffahrt".repeat(6)}` });
  for (const section of ["", "diary", "vision", "review", "work", "rules"]) {
    await open(section);
    await page.evaluate(() => { for (const el of document.querySelectorAll(".cc details:not([open]) > summary")) el.click(); });
    assert.ok(await main.evaluate((el) => el.scrollWidth <= el.clientWidth), `${section || "overview"} is too wide`);
    assert.ok(await page.locator(".cc-tabs .on").evaluate((el) => { const own = el.getBoundingClientRect(), strip = el.parentElement.getBoundingClientRect(); return own.left >= strip.left - 1 && own.right <= strip.right + 1; }), `${section || "overview"} is out of view`);
  }
});

test("a review: asked here, answered by an AI, decided by a person", async (t) => {
  const { page, app, call, id, add, command, seen, open } = await center(t, { section: "review", vision: "Keep the originals." }), proposal = (action) => page.locator(".pr-proposal", { hasText: action }), board = async () => call("GET", `/api/projects/${id}`);
  await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { document.title = text; }; });
  const { id: format } = await add("Originals as TIFF");
  await seen();
  await command("gaps").click();
  assert.match(await page.locator("#pr-focus").inputValue(), /not yet covered/);
  await command("request").click();
  await command("copy").click();
  await until(async () => (await page.title()).startsWith(`Call get_project_review for project ${id}.`));
  const client = new Client({ name: "Reviewer", version: "1" }), use = async (name, args) => { const { content, isError } = await client.callTool({ name, arguments: args }); assert.ok(!isError, content[0].text); return JSON.parse(content[0].text); };
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`)));
  t.after(() => client.close());
  const { run, revision, snapshot, vision_key } = await use("get_project_review", { project: id }), suggest = (action, items = []) => ({ category: "next", action, goal: "Keep the originals", items, reason: "<b>Nobody</b> has checked it.", benefit: "Mistakes show early." });
  await use("submit_project_review", { project: id, run, snapshot, expected_revision: revision, vision_check: { vision_key, reference: "Keep the originals.", approach: "Check format and retention against the source policy.", result: "All suggestions preserve the original scans.", aligned: true }, assessment: "Decided, not checked.", suggestions: [suggest("Read one back", [format]), suggest("Count them"), suggest("Buy boxes")] });
  await proposal("Read one back").waitFor();
  assert.match(await proposal("Read one back").textContent(), /<b>Nobody<\/b> has checked it\./);
  await proposal("Read one back").locator('[data-command="accept"]').click();
  await page.locator(".pr-section[data-key=decisions]").waitFor();
  await proposal("Count them").locator('[data-command="later"]').click();
  await proposal("Count them").getByText("Deferred ·").waitFor();
  assert.deepEqual((await board()).items.filter(({ kind }) => kind === "task").map(({ title }) => title), ["Read one back"]);
  await add("From outside");
  await seen();
  assert.match(await proposal("Buy boxes").textContent(), /The project has changed\. Review this suggestion again/);
  assert.equal(await command("accept").count(), 0, "nothing is accepted on an outdated basis");
  await open("overview");
  await room(page, "suggestions");
  assert.deepEqual(await page.locator("#room .pr-proposal h3").allTextContents(), ["Buy boxes", "Count them"]);
  await page.locator("#room .pr-proposal", { hasText: "Buy boxes" }).locator('[data-command="reject"]').click();
  await until(async () => (await board()).review.suggestions.filter(({ status }) => status === "reject").length === 1);
});

test("the settings of the review keep what was typed, and say what is missing", async (t) => {
  const { page, call, id, add, command, seen } = await center(t, { section: "review" }), value = (selector) => page.locator(selector).inputValue(), policy = async () => (await call("GET", `/api/projects/${id}`)).review?.policy;
  await page.locator("[data-key=autonomy] > summary").click();
  await page.locator("[data-key=assistant] > summary").click();
  await page.locator("#as-relay").check();
  await page.locator("#as-provider").focus();
  await page.locator("#as-provider").selectOption("ollama");
  await page.getByText("node bin/companion.mjs --doctor --provider ollama").waitFor();
  assert.equal(await focused(page), "as-provider");
  await page.locator("#pr-provider").selectOption("claude");
  await page.locator("#pr-trigger").selectOption("startup");
  await page.locator("#pr-hours").fill("77");
  await page.locator("#pr-always").check();
  await add("From outside");
  await seen();
  assert.deepEqual([await value("#pr-hours"), await page.locator("#pr-always").isChecked(), await page.locator("#as-relay").isChecked(), await value("#as-provider")], ["77", true, true, "ollama"]);
  await page.locator("#pr-hours").fill("");
  await command("configure").click();
  assert.deepEqual([await focused(page), await policy()], ["pr-hours", undefined]);
  await page.locator("#pr-hours").fill("0");
  await command("configure").click();
  await page.getByText("Autonomous access · configured").waitFor();
  assert.deepEqual(await policy(), { trigger: "startup", tasks: false, hours: 0, limit: 1, quiet: 2, companion: { provider: "claude", daily: 1, always: true, journal: false } });
  assert.equal(await value("#as-provider"), "ollama", "the other form is not saved and not lost");
});

test("companion commands keep the chosen model with its provider and saved settings separate", async (t) => {
  const { page, id, call, seen } = await center(t, { section: "review", context: { serviceWorkers: "block" } });
  const path = `/api/projects/${id}`, board = await call("GET", path), assistant = { provider: "claude", model: "opus" };
  const review = { assistant, policy: { trigger: "startup", companion: { provider: "ollama", daily: 1 } },
    companions: [{ provider: "claude", models: ["opus", "shared"], at: Date.now() }, { provider: "ollama", models: ["qwen", "shared"], at: Date.now() }] };
  await page.route(`**${path}`, route => route.fulfill({ json: { ...board, review } }));
  await seen();
  for (const section of ["autonomy", "assistant"]) await page.locator(`[data-key=${section}] > summary`).click();
  const provider = page.locator("#as-provider"), model = page.locator("#as-model");
  const start = section => page.locator(`[data-key=${section}] code`).filter({ hasText: "--project" }).textContent();
  assert.match(await start("autonomy"), /--provider ollama --model MODELL$/);
  await provider.focus();
  await provider.selectOption("ollama");
  assert.deepEqual([await focused(page), await model.inputValue()], ["as-provider", ""]);
  assert.match(await start("assistant"), /--provider ollama --model MODELL --watch$/);
  await model.focus();
  await model.selectOption("qwen");
  assert.equal(await focused(page), "as-model");
  assert.match(await start("assistant"), /--model qwen --watch$/);
  assert.match(await start("autonomy"), /--model MODELL$/, "an unsaved choice does not change automatic reviews");
  await model.selectOption("shared");
  await provider.selectOption("claude");
  assert.equal(await model.inputValue(), "opus", "even identical model names belong to one provider");
  await provider.selectOption("ollama");
  assert.equal(await model.inputValue(), "shared");
  await page.locator("#pr-provider").selectOption("claude");
  assert.match(await start("autonomy"), /--provider ollama --model MODELL$/, "the launch instructions describe the saved provider");
  Object.assign(assistant, { provider: "ollama", model: "qwen" });
  await seen();
  assert.match(await start("autonomy"), /--model qwen$/);
  assert.match(await start("assistant"), /--model shared --watch$/);
  review.companions[1].models = ["qwen"];
  await seen();
  assert.equal(await model.inputValue(), "");
  assert.match(await start("assistant"), /--model MODELL --watch$/, "a draft is unavailable when the model disappears");
});

test("a task goes to an agent; giving an approval asks, taking it back does not", async (t) => {
  const { page, call, id, items, add, command, seen } = await center(t, { section: "review" }), says = (text) => page.locator(".pr-delegation").getByText(text).first().waitFor();
  const { id: task } = await add("Read one back", { kind: "task" });
  await seen();
  let asked = 0, answer = false;
  page.on("dialog", (dialog) => { asked++; return answer ? dialog.accept() : dialog.dismiss(); });
  await page.locator("[data-key=delegation] > summary").click();
  await page.locator("#dl-note").fill("Only read");
  await page.locator("#dl-merge").check();
  await command("delegate").click();
  assert.deepEqual([asked, await page.locator("#dl-note").inputValue(), await page.locator(".pr-delegation").count()], [1, "Only read", 0], "nothing happens without a yes");
  answer = true;
  await command("delegate").click();
  await says("Merge: approved · Deployment: not approved");
  await command("merge").click();
  await says("Merge: not approved · Deployment: not approved");
  assert.equal(asked, 2);
  await command("deploy").click();
  await says("Merge: not approved · Deployment: approved");
  const [{ item_revision }] = (await items(id)).filter((entry) => entry.id === task);
  await call("PATCH", `/api/items/${task}`, { title: "Another task", expected_revision: item_revision });
  await says("The task has changed since the approval. Please approve again.");
  await says("Merge: not approved · Deployment: not approved");
  await command("withdraw").click();
  await says(/^Withdrawn/);
  assert.equal(await command("merge").count(), 0);
  assert.equal((await call("GET", `/api/projects/${id}`)).review.delegations[0].status, "withdrawn");
});

test("work shows what an AI changed; samples come on request and say so", async (t) => {
  const { page, app, id } = await center(t, { section: "work" }), client = new Client({ name: "Helper", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`)));
  t.after(() => client.close());
  await client.callTool({ name: "add_items", arguments: { project: id, items: [{ title: "By an AI", kind: "note", parent: null }] } });
  await page.locator(".cc-row", { hasText: "By an AI" }).waitFor();
  assert.equal(await page.locator(".cc-pending").count(), 1);
  await page.locator("[data-cc-sample]").check();
  await page.locator(".cc-instance").first().waitFor();
  assert.deepEqual([await page.locator(".cc-instance").count(), await page.locator(".cc-part.sample").count(), await page.locator(".cc-sample-banner").count()], [2, 4, 1]);
  await page.locator(".cc-instance summary").first().click();
  assert.ok(await page.locator(".cc-instance dt", { hasText: "Next step" }).first().isVisible());
  await page.locator("[data-cc-sample]").uncheck();
  await page.locator(".cc-pending").waitFor();
});

test("the room of the skills shows them whole and keeps open what somebody reads", async (t) => {
  const { page, add, seen } = await center(t, { section: "rules" });
  await page.locator(".cc-skills li").first().waitFor();
  // Each says when an AI app gets it.
  const listed = async (rows, name) => Object.fromEntries((await rows.evaluateAll((all, name) => all.map((row) => [row.querySelector(name).firstChild.textContent.trim(), row.innerText.replace(/\s+/g, " ")]), name)));
  const labels = await listed(page.locator(".cc-skills li"), "b");
  assert.deepEqual(Object.keys(labels), ["astwerk", "astwerk-writing", "astwerk-structure", "astwerk-restructure", "astwerk-journal", "astwerk-history", "astwerk-review"]);
  for (const [name, when] of [["astwerk", "delivered automatically"], ["astwerk-writing", "delivered automatically"], ["astwerk-structure", "with the matching tool"], ["astwerk-restructure", "with the matching tool"], ["astwerk-review", "during review"]]) assert.ok(labels[name].includes(when), labels[name]);
  await room(page, "skills");
  const skill = page.locator("#room details").filter({ has: page.locator("summary", { hasText: "astwerk-review" }) });
  assert.match(await skill.locator("summary").innerText(), /during review/);
  await skill.locator("summary").click();
  await add("From outside");
  await seen();
  await page.evaluate(() => window.show());
  assert.ok(await skill.locator("pre").isVisible());
  assert.match(await skill.locator("pre").textContent(), /astwerk/i);
});
test("a personal skill enters just this project after the person reviews and saves its text", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-personal-")), previous = process.env.ASTWERK_SKILLS_DIR;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.ASTWERK_SKILLS_DIR;
    else process.env.ASTWERK_SKILLS_DIR = previous;
  });
  fs.mkdirSync(path.join(dir, "planting"));
  fs.writeFileSync(path.join(dir, "planting", "SKILL.md"), "---\nname: planting\ndescription: My writing guide\n---\n\nOutline: Ground, roots, crown.");
  process.env.ASTWERK_SKILLS_DIR = dir;
  const { page, id, call, act, field, project, base } = await center(t, { section: "rules" });
  const read = which => call("GET", `/api/projects/${which}/context/rules`);
  await page.locator(".cc-starts").waitFor();
  await act("cc-copy-skill").click();
  assert.equal(await field.inputValue(), "## planting\n\nOutline: Ground, roots, crown.");
  assert.equal((await read(id)).body, "");
  await act("cc-save").click();
  await until(async () => (await read(id)).version > 0);
  assert.match((await read(id)).body, /Ground, roots, crown/);
  assert.equal((await read(project)).body, "");

  // A skill selected just for a review applies there and stays out of
  // general instructions to the next app working on this other project.
  const configure = async fields => call("POST", `/api/projects/${project}/review-request`, { expected_revision: (await read(project)).revision, ...fields });
  await configure({ action: "assistant", prompt: "", skills: ["planting", "astwerk"], relay: false, provider: "", agent_model: "" });
  await configure({ action: "request", focus: "Check the outline" });
  const client = new Client({ name: "Gardener", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
  t.after(() => client.close());
  const invoke = async (name, args) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    assert.ok(!isError, content[0].text);
    return content.map(block => block.text).join("\n");
  };
  const review = await invoke("get_project_review", { project });
  assert.match(review, /Ground, roots, crown/);
  assert.match(review, /do not apply here: \\"A list is only for things of the same kind\.\\"/);
  const ordinary = await invoke("project_context", { project, view: "vision" });
  assert.doesNotMatch(ordinary, /Ground, roots, crown|do not apply here/);
});
