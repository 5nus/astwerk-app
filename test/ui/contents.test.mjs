// The contents of a project, documents made from them, presenting, printing and learning.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

const browser = process.env.ASTWERK_TEST_BROWSER ?? "chromium", ROW = ".cn-table tbody tr";

/** A project of its own and what the tests do with it. */
async function room(t, options) {
  const own = await astwerk(t, options), { app, base, page, context, call } = own, { id } = await call("POST", "/api/projects", { name: "Glacier" });
  await context.addInitScript(() => {
    window.print = () => { window.printed = [...document.querySelectorAll("#print img")].map((image) => image.naturalWidth); };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copied = text; } } });
  });
  const add = async (kind, title, parent = null, more = {}) => (await call("POST", `/api/projects/${id}/items`, { kind, title, parent, ...more })).id;
  const items = () => own.items(id), entry = async (which) => (await items()).find((each) => each.id === which);
  const change = async (which, fields) => call("PATCH", `/api/items/${which}`, { ...fields, expected_revision: (await entry(which)).item_revision });
  const remove = async (which) => call("DELETE", `/api/items/${which}?expected_revision=${(await call("GET", `/api/projects/${id}`)).project.rev}`);
  const open = async (at, wait = "#view .topic-page") => { await page.goto(`${base}/#/p/${id}/${at}`); await page.locator(wait).first().waitFor(); };
  /** Runs an action of an entry whose own button only another part draws. */
  const act = (name, data = {}) => page.evaluate(([name, data]) => { const button = document.body.appendChild(document.createElement("button")); Object.assign(button.dataset, { act: name, ...data }); button.click(); button.remove(); }, [name, data]);
  /** The page takes over what has changed elsewhere. */
  const seen = () => page.evaluate(async () => { const { reload } = await import("/core.js"); await reload(); });
  /** Says that entries were made and changed so many days ago. */
  const dated = (ages) => {
    const sql = new DatabaseSync(path.join(app.dir, "astwerk.db")), set = sql.prepare("UPDATE items SET created_at = ?1, updated_at = ?1 WHERE id = ?2");
    for (const [which, days] of ages) set.run(new Date(Date.now() - days * 86_400_000).toISOString(), which);
    sql.close();
  };
  const upload = async (name, bytes, parent) => [await (await fetch(`${base}/api/projects/${id}/files?${new URLSearchParams({ name, ...(parent && { parent }) })}`, { method: "POST", body: bytes })).json()].flat()[0].id;
  const texts = (selector) => page.locator(selector).allTextContents().then((all) => all.map((text) => text.replace(/\s+/g, " ").trim())), button = (name) => page.locator(`#view [data-act="${name}"]`), box = (selector) => page.locator(selector).first().boundingBox();
  return { ...own, id, add, items, entry, change, remove, open, act, seen, dated, upload, texts, button, box };
}
const focus = (page) => page.evaluate(() => { const { id, dataset, localName } = document.activeElement; return id || dataset.act || dataset.do || (dataset.go && `go ${dataset.go}`) || dataset.grade || localName; });

// ── Contents ────────────────────────────────────────────────

test("filter, choice and what is being typed outlive drawings and changes from outside", async (t) => {
  const { page, id, base, add, remove, open, seen, texts, button } = await room(t), ice = await add("topic", "Ice"), titles = () => texts(`${ROW} .cn-open`);
  const [retreat] = [await add("note", "Retreat", ice), await add("note", "Melting", ice), await add("source", "Archive", null, { url: "https://example.org/" }), await add("task", "Measure", ice)];
  await open("contents");
  assert.deepEqual([await titles(), await texts(".cn-count")], [["Archive", "Melting", "Retreat"], ["3 Entries"]], "tasks have a room of their own");
  await page.locator("[data-pick]").nth(2).check({ force: true });
  await page.locator("#cn-query").pressSequentially("Ret");
  await add("note", "Retreat again");
  await seen();
  await page.keyboard.type("reat");
  await until(async () => (await titles()).length === 2 && await page.evaluate(() => JSON.stringify(sessionStorage).includes("Retreat")));
  assert.deepEqual([await page.locator("#cn-query").inputValue(), await focus(page), await texts(".cn-selection b"), await texts(".cn-count")], ["Retreat", "cn-query", ["1 Selected"], ["2 of 4 Entries"]]);
  await page.reload();
  await until(async () => (await titles()).length === 2, "still filtered after loading again");
  await button("contents-clear").waitFor({ state: "detached" });
  await page.locator("#cn-query").fill("nothing like it");
  await button("contents-clear").click();
  assert.deepEqual([(await titles()).length, await focus(page)], [4, "cn-query"]);
  await page.locator(`[data-pick="${retreat}"]`).check({ force: true });
  await remove(retreat);
  await seen();
  assert.equal(await page.locator(".cn-selection").isHidden(), true, "what is gone is no longer chosen");
  // A kind that does not occur in a branch neither hides its entries nor counts when all are chosen.
  await page.locator('[data-type="Source"]').click();
  assert.deepEqual(await titles(), ["Archive"]);
  await add("note", "Third", ice);
  await page.goto(`${base}/#/p/${id}/contents/${ice}`);
  await until(async () => (await titles()).length === 2);
  await page.locator("[data-pick]").first().check({ force: true });
  assert.equal(await page.locator("[data-pick-all]").isChecked(), false);
  await page.locator("[data-pick-all]").check({ force: true });
  assert.deepEqual(await texts(".cn-selection b"), ["2 Selected"]);
});

test("order and appearance stay, and cards name the order they stand in", async (t) => {
  const { page, add, open, texts, button } = await room(t), ice = await add("topic", "Ice"), deep = await add("topic", "Deep", ice), report = await add("document", "Report", deep, { body: "Words of the report." });
  await add("note", "Below the report", report);
  await add("note", "Why?", ice, { origin: "Claude" });
  await open("contents");
  await page.locator('[data-act="contents-sort"][data-by="origin"]').click();
  assert.deepEqual([(await texts(`${ROW} .cn-open`))[0], await page.locator("th[aria-sort]").getAttribute("aria-sort")], ["Why?", "ascending"]);
  await page.locator('[data-mode="cards"]').click();
  assert.equal(await page.locator("#cn-sort option:checked").textContent(), "By author");
  await page.locator("#cn-sort").selectOption("topic");
  assert.deepEqual(await texts(".cn-group h2"), ["Ice1", "Ice › Deep2"], "what lies under a document belongs to its topic");
  assert.match((await texts(`[data-row="${report}"] .cn-words`))[0], /^Words of the report/);
  await page.locator(".cn-group h2 button").last().click();
  await until(() => page.evaluate((deep) => location.hash.endsWith(`/contents/${deep}`), deep));
  await page.reload();
  await page.locator(".cn-cards").waitFor();
  assert.deepEqual([await page.locator("#cn-sort").inputValue(), await page.locator("#cn-topic").inputValue()], ["topic", String(deep)]);
  await button("open").first().click();
  await page.locator(`#editor[data-id="${report}"], #editor #ed-title`).first().waitFor();
  assert.equal(await page.locator(".cn-card.active").count(), 1);
});

test("the arrow keys walk through a long list, and nothing they reach is covered", async (t) => {
  const { page, add, open, box, button, texts } = await room(t);
  await Promise.all(Array.from({ length: 300 }, (_, n) => add("note", `Note ${n + 1}`)));
  await open("contents");
  await page.locator('[data-by="title"]').click();
  assert.equal(await page.locator(ROW).count(), 120, "a long list begins with a part");
  await page.locator(".cn-open").nth(60).focus();
  for (let n = 0; n < 45; n++) await page.keyboard.press("ArrowUp");
  const covered = () => page.evaluate(() => { const row = document.activeElement.getBoundingClientRect(), head = document.querySelector(".cn-table th").getBoundingClientRect(), bar = document.querySelector(".cn-selection"); return [row.top < head.bottom - 1, bar.offsetHeight > 0 && row.bottom > bar.getBoundingClientRect().top + 1]; });
  assert.deepEqual([await page.evaluate(() => document.activeElement.textContent.trim()), await covered()], ["Note 16", [false, false]]);
  await page.locator("[data-pick]").first().check({ force: true });
  await page.locator(".cn-open").nth(20).focus();
  for (let n = 0; n < 30; n++) await page.keyboard.press("ArrowDown");
  assert.deepEqual(await covered(), [false, false]);
  await page.locator(".cn-more").scrollIntoViewIfNeeded();
  await until(async () => await page.locator(ROW).count() > 120, "more once the end comes near");
  assert.deepEqual(await texts('[data-act="contents-pick-all"]'), ["Select all 300"]);
  await button("contents-pick-all").click();
  assert.deepEqual([await texts(".cn-selection b"), await page.locator("[data-pick-all]").isChecked()], [["300 Selected"], true]);
  // With Shift everything between two boxes follows.
  await button("contents-pick-none").click();
  await page.locator("[data-pick]").nth(3).click({ force: true });
  await page.locator("[data-pick]").nth(9).click({ force: true, modifiers: ["Shift"] });
  assert.deepEqual(await texts(".cn-selection b"), ["7 Selected"]);
  assert.ok((await box(".contents")).width <= 1440);
});

test("chosen entries move in one step that can be taken back", async (t) => {
  const { page, add, entry, open, seen, texts, button } = await room(t), ice = await add("topic", "Ice"), report = await add("document", "Report"), below = await add("note", "Below", report), other = await add("note", "Other");
  await open("contents");
  await page.locator("[data-pick-all]").check({ force: true });
  await button("contents-move").click();
  await page.locator(`#dialog [name="pick"][value="${ice}"]`).check({ force: true });
  assert.deepEqual(await texts("#dialog h2"), ["Move 2 Entries"], "what lies under a chosen entry comes along");
  await page.locator('#dialog [value="go"]').click();
  await page.locator("#toast button").waitFor();
  assert.deepEqual([(await entry(report)).parent, (await entry(below)).parent, (await entry(other)).parent], [ice, report, ice]);
  assert.match((await texts("#toast"))[0], /^Moved 2 Entries to “Ice”/);
  await page.locator("#toast button").click();
  await until(async () => (await entry(report)).parent === null);
  // Undo on disk finishes before the displayed rows have moved back into place.
  await page.locator(`tr[data-row="${other}"] .cn-none`).waitFor();
  // Whoever moves by an old state of the project is told, and nothing moves.
  await page.locator(`[data-pick="${other}"]`).check();
  await button("contents-move").click();
  await add("note", "Meanwhile");
  await page.locator(`#dialog [name="pick"][value="${ice}"]`).check({ force: true });
  await page.locator('#dialog [value="go"]').click();
  await until(async () => (await texts("#toast.error")).length === 1);
  assert.equal((await entry(other)).parent, null);
  await seen();
  assert.equal(await page.locator(".cn-selection b").textContent(), "1 Selected", "the choice is still there for another try");
});

for (const phone of [false, true]) test(`the timeline leads to every month${phone ? " on a phone" : ""}`, async (t) => {
  const { page, add, dated, open, texts } = await room(t, { phone }), ages = [];
  for (let n = 0; n < 60; n++) ages.push([await add("note", `Note ${n}`), n * 7]);
  dated(ages);
  await open("contents");
  await page.locator('[data-mode="timeline"]').click();
  assert.ok((await texts("h2[data-month]")).length > 1);
  for (const n of [6, 2]) {
    await page.locator(".cn-bars button").nth(n).click();
    const key = await page.locator(".cn-bars button").nth(n).getAttribute("data-key"), at = () => page.evaluate((key) => [`h2[data-month="${key}"]`, `.cn-day[data-key^="${key}"]`].map((each) => { const { top, bottom } = document.querySelector(each).getBoundingClientRect(); return [Math.round(top), Math.round(bottom)]; }), key);
    const [[, head], [day]] = await at();
    assert.ok(day >= head - 1 && day < head + 60, `the first day of ${key} stands right below its month: ${day}, ${head}`);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("many years fit above the timeline, and a phone shows whole dates", async (t) => {
  const { page, add, dated, open } = await room(t, { phone: true }), ages = [];
  for (let n = 0; n < 24; n++) ages.push([await add("note", `Note ${n}`), 20 + n * 365]);
  dated(ages);
  await open("contents");
  assert.equal((await page.locator("th.c-updated").boundingBox()).width, 82, "leave the title its full width on a phone");
  assert.deepEqual(await page.locator("td.c-updated").evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth).map((cell) => cell.textContent)), [], "no date is cut");
  await page.locator('[data-mode="timeline"]').click();
  const labels = await page.locator(".cn-bars small").evaluateAll((all) => all.filter((each) => getComputedStyle(each).visibility === "visible" && each.textContent).map((each) => { const range = document.createRange(); range.selectNodeContents(each); const { left, right } = range.getBoundingClientRect(); return [left, right]; }));
  assert.ok(labels.length > 3 && labels.every(([left], n) => !n || left > labels[n - 1][1] + 2), "years stand apart");
  const widths = await page.locator(".cn-bars i").evaluateAll((all) => all.map((each) => each.getBoundingClientRect().width));
  assert.ok(Math.max(...widths) - Math.min(...widths) < 1.5, "a bar is as wide as the next one, with or without a label");
});

// ── Documents ───────────────────────────────────────────────

/** A branch with two notes, and the page that makes a document of them. */
async function desk(t, options) {
  const own = await room(t, options), { page, add } = own, ice = await add("topic", "Ice"), snow = await add("topic", "Snow"), firn = await add("note", "Firn", ice, { body: "Old snow." }), melt = await add("note", "Melt", ice, { body: "Water." });
  return { ...own, ice, snow, firn, melt, title: page.locator("#cp-title"), answer: page.locator("#cp-answer"), sheet: page.locator(".cp-sheet"), documents: async () => (await own.items()).filter(({ kind }) => kind === "document") };
}

test("a long topic keeps its count and disclosure arrow in the document column", async t => {
  const { page, add, open } = await room(t, { phone: true });
  const title = "Exhibition at the Natural History Museum with a title that cannot fit on one line";
  const topic = await add("topic", title);
  await add("note", "First exhibit", topic);
  await add("note", "Second exhibit", topic);
  await open("compose", ".cp-tree");
  const row = page.locator(`.cp-tree [data-topic="${topic}"] > summary`), box = row.locator("input");
  assert.ok((await box.getAttribute("aria-label")).includes(title));
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await row.scrollIntoViewIfNeeded();
    assert.ok(await row.evaluate(el => {
      const bounds = el.closest(".cp-tree").getBoundingClientRect(), count = el.querySelector("small").getBoundingClientRect();
      const arrow = getComputedStyle(el, "::after");
      return el.scrollWidth <= el.clientWidth && count.right + parseFloat(arrow.width) <= Math.min(innerWidth, bounds.right);
    }), `count and arrow fit at ${width}px`);
    await box.uncheck();
    assert.equal(await row.locator("small").innerText(), "0 of 2");
    await box.check();
    assert.equal(await row.locator("small").innerText(), "2");
  }
});

test("what somebody typed for a document stays through another branch, a drawing and a reload", async (t) => {
  const { page, add, open, seen, texts, ice, snow, firn, title, answer, sheet, button } = await desk(t);
  await open("compose");
  assert.match(await sheet.innerText(), /^Glacier\n[\s\S]*Ice\n[\s\S]*Old snow\./);
  await title.fill("State of the ice");
  await page.locator('[value="report"]').check();
  await page.locator('[data-via="chat"]').click();
  await answer.fill("An answer");
  await page.locator(`[data-entry="${firn}"]`).uncheck();
  await add("note", "Later", ice);
  await seen();
  assert.deepEqual([await title.inputValue(), await answer.inputValue(), await page.locator(`[data-entry="${firn}"]`).isChecked(), await page.locator(`[data-branch="${ice}"]`).evaluate((box) => box.indeterminate)], ["State of the ice", "An answer", false, true]);
  await page.locator("#cp-scope").selectOption(String(ice));
  await until(() => page.evaluate((ice) => location.hash.endsWith(`/compose/${ice}`), ice));
  assert.deepEqual([await title.inputValue(), await answer.inputValue(), await page.locator('[value="report"]').isChecked(), await page.locator("[data-entry]").count()], ["State of the ice", "An answer", true, 3]);
  // The last letters before a reload count too.
  await title.focus();
  await page.keyboard.press("End");
  await page.keyboard.type(" now");
  await page.reload();
  await title.waitFor();
  assert.deepEqual([await title.inputValue(), await answer.inputValue()], ["State of the ice now", "An answer"]);
  // A place once chosen stays as well.
  await button("compose-place").click();
  await page.locator(`#dialog [name="pick"][value="${snow}"]`).check({ force: true });
  await page.locator('#dialog [value="go"]').click();
  await until(async () => (await texts('[data-act="compose-place"]'))[0] === "Snow");
  await page.locator("#cp-scope").selectOption("");
  await until(() => page.evaluate(() => location.hash.endsWith("/compose")));
  assert.deepEqual(await texts('[data-act="compose-place"]'), ["Snow"]);
});

test("a double click makes one document, filed with what it rests on", async (t) => {
  const { page, open, ice, firn, melt, documents, button, texts } = await desk(t);
  await open(`compose/${ice}`);
  await page.locator(`[data-entry="${melt}"]`).uncheck();
  await button("compose-file").dblclick();
  await until(async () => (await documents()).length > 0);
  await page.locator("#editor #ed-title").waitFor();
  await page.waitForTimeout(300);
  const [made, ...more] = await documents();
  assert.deepEqual([more.length, made.title, made.parent], [0, "Ice", ice]);
  assert.match(made.body, new RegExp(`^## Firn\\n\\nOld snow\\.\\n\\n## Source entries\\n\\nAs of [\\dT:-]+Z, Composition\\n\\n- \\[\\[#${firn}\\]\\] Firn\\n$`));
  assert.match((await texts("#toast"))[0], /^Document created/);
  await open("compose");
  assert.equal(await page.locator(`[data-entry="${made.id}"]`).isChecked(), false, "it stays out of the next one, or that would say everything twice");
});

test("an answer from a chat becomes a document that rests on what was copied", async (t) => {
  const { page, open, change, firn, answer, documents, button } = await desk(t);
  await open("compose");
  await page.locator('[value="report"]').check();
  await page.locator('[data-via="chat"]').click();
  await button("compose-copy").click();
  await until(async () => await focus(page) === "cp-answer");
  assert.match(await page.evaluate(() => window.copied), /<eintrag nr="\d+" titel="Firn" art="Note, Ice">\nOld snow\.\n<\/eintrag>/);
  await page.waitForTimeout(1100);
  await change(firn, { body: "Very old snow." });
  await answer.fill("# The report\n\nSnow gets old.");
  await button("compose-answer").click();
  await until(async () => (await documents()).length === 1);
  const [{ id: made, title, body, origin, review }] = await documents();
  assert.deepEqual([title, body.split("\n")[0], origin, review], ["The report", "Snow gets old.", "KI-Chat", true]);
  await page.locator("#editor .basis").waitFor();
  assert.match(await page.locator("#editor .basis").innerText(), /changed|modified/i, "an entry that changed while the chat was writing counts as changed");
  assert.equal(await page.locator("#editor .basis").count(), 1);
  assert.ok(made);
});

test("renewing keeps to its document and asks before it replaces newer words", async (t) => {
  const { page, add, change, entry, open, act, seen, ice, firn, answer, documents, button, texts } = await desk(t);
  const report = await add("document", "Report", ice, { body: `Old words.\n\n## Source entries\n\nAs of 2026-01-01T00:00:00Z, Report\n\n- [[#${firn}]] Firn\n` });
  await open("contents");
  await act("compose-again", { id: report });
  await page.locator(".compose h1", { hasText: "Update document" }).waitFor();
  assert.deepEqual([await page.locator(`[data-entry="${firn}"]`).isChecked(), await page.locator(`[data-entry="${report}"]`).count(), await texts(".cp-entry em")], [true, 0, ["New", "New"]]);
  await page.locator("#cp-scope").selectOption("");
  await until(() => page.evaluate(() => location.hash.endsWith("/compose")));
  assert.deepEqual([await texts(".compose h1"), await page.locator(`[data-entry="${firn}"]`).isChecked()], [["Update document"], true], "another branch is no other document");
  await page.locator('[data-via="chat"]').click();
  await button("compose-copy").click();
  await until(() => page.evaluate(() => window.copied?.includes("Old words.")));
  await change(report, { body: `${(await entry(report)).body.replace("Old words.", "Words of my own.")}` });
  await answer.fill("New words.");
  await seen();
  await button("compose-answer").click();
  await page.locator("#dialog h2", { hasText: "Replace the newer text?" }).waitFor();
  await page.keyboard.press("Escape");
  assert.match((await entry(report)).body, /^Words of my own\./);
  assert.equal(await answer.inputValue(), "New words.");
  await button("compose-answer").click();
  await page.locator('#dialog [value="go"]').click();
  await until(async () => /^New words\.\n\n## Source entries/.test((await entry(report)).body));
  assert.equal((await documents()).length, 1);
});

test("a formatted answer keeps its headings and lists", async (t) => {
  const { page, open, answer } = await desk(t);
  await open("compose");
  await page.locator('[value="report"]').check();
  await page.locator('[data-via="chat"]').click();
  // Copied as somebody copies it: chosen on a page, by the keyboard.
  await page.evaluate(() => {
    const said = Object.assign(document.createElement("div"), { innerHTML: "<h2>Where we are</h2><ul><li>Ice melts</li><li>Snow falls</li></ul>", id: "said" });
    document.body.append(said);
    getSelection().selectAllChildren(said);
  });
  await page.keyboard.press("ControlOrMeta+c");
  await answer.focus();
  await page.keyboard.press("ControlOrMeta+v");
  await until(async () => (await answer.inputValue()) !== "");
  assert.match(await answer.inputValue(), /^## Where we are\n\n[-*] Ice melts\n[-*] Snow falls\s*$/);
});

test("a long name stays in its column, and what is off stays off", async (t) => {
  const { page, add, open, box, button, texts, id, call } = await desk(t), long = await add("topic", "A topic with a name that is far too long for the narrow column of the choice");
  await add("note", "Inside", long, { body: "Text" });
  await call("PATCH", `/api/projects/${id}`, { aiAccess: "read" }).catch(() => {});
  await open("compose");
  const { x, width } = await box(".cp-set"), summary = await page.locator(`[data-topic="${long}"] > summary`).boundingBox();
  assert.ok(summary.x + summary.width <= x + width + 1, `${summary.width} of ${width}`);
  await page.locator("[data-all]").click();
  assert.deepEqual([await button("compose-file").isDisabled(), await button("compose-save").isDisabled(), await texts(".cp-count")], [true, true, ["0 Entries, about 0 words"]]);
});

// ── Presenting and printing ─────────────────────────────────

const TALK = "## One\n\nA point\n\nNotes:\nSay hello.\n\n---\n\n## Two\n\nNotes are important: they stay here.\n\n---\n\n## Three\n\nThe end";

test("a talk is given by the keyboard alone", async (t) => {
  const { page, add, open, act } = await room(t), other = await add("note", "Other"), talk = await add("document", "Talk", null, { body: TALK.replace("A point", `See [[#${other}]]`) });
  const at = () => page.locator(".show-at").textContent(), press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); return at(); };
  await open("contents");
  await page.locator(".cn-open").first().focus();
  await act("present", { id: talk });
  await page.locator(".show .slide").waitFor();
  assert.deepEqual([await at(), await press("ArrowRight"), await press("n"), await page.locator(".show-notes").innerText()], ["1 / 4", "2 / 4", "2 / 4", "Say hello."]);
  // A reference is a word here: a click on it goes on like anywhere else on the slide.
  const link = await page.locator(".slide .ref-inline").boundingBox();
  await page.mouse.click(link.x + link.width / 2, link.y + link.height / 2);
  assert.deepEqual([await at(), await page.locator("#editor #ed-title").count()], [link.x < 480 ? "1 / 4" : "3 / 4", 0]);
  assert.equal(await press("End"), "4 / 4");
  assert.deepEqual([await press("Home", "ArrowRight", "ArrowRight"), await page.locator(".slide").innerText()], ["3 / 4", "Two\n\nNotes are important: they stay here."]);
  // The button goes out on the last slide; the keys must go on working.
  await page.locator('[data-go="1"]').click();
  assert.deepEqual([await at(), await press("ArrowLeft"), await press("Home")], ["4 / 4", "3 / 4", "1 / 4"]);
  await press("ArrowRight");
  await page.locator('[data-go="-1"]').click();
  assert.deepEqual([await at(), await press(" ")], ["1 / 4", "2 / 4"]);
  // The page fills the screen, since no browser does it for a dialog.
  await press("f");
  await until(() => page.evaluate(() => !!document.fullscreenElement), "full screen");
  await press("f");
  await until(() => page.evaluate(() => !document.fullscreenElement));
  await page.keyboard.press("Escape");
  await page.locator(".show").waitFor({ state: "detached" });
  assert.equal(await focus(page), "open", "back where it was started");
});

test("a slide with too much text gets smaller, and a phone turns by a swipe", async (t) => {
  const { page, add, open, act } = await room(t, { phone: true }), talk = await add("document", "Talk", null, { body: `## Much\n\n${"- A point that takes a whole line of the slide\n".repeat(40)}\n---\n\n## Two\n\nText` });
  await open("contents");
  await act("present", { id: talk });
  await page.locator(".show .slide").waitFor();
  const swipe = (from, to) => page.locator(".show-stage").evaluate((stage, [from, to]) => { for (const [type, x] of [["touchstart", from], ["touchend", to]]) { const touch = { clientX: x, clientY: 300 }; stage.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchstart" ? [touch] : [], changedTouches: [touch] })); } }, [from, to]);
  await swipe(300, 100);
  assert.equal(await page.locator(".show-at").textContent(), "2 / 3");
  const slide = await page.locator(".slide").evaluate((el) => [Number(el.style.getPropertyValue("--fit")), el.getBoundingClientRect().right <= innerWidth + 1, getComputedStyle(el).overflowY]);
  assert.deepEqual(slide, [.46, true, "auto"], "down to half its size, then it scrolls");
  await swipe(100, 130);
  await swipe(100, 300);
  assert.equal(await page.locator(".show-at").textContent(), "1 / 3");
});

test("a narrow print preview shows whole slides and still makes a landscape PDF", async t => {
  const { page, open, act, add } = await room(t, { phone: true });
  const talk = await add("document", "Talk", null, { body: TALK });
  await open("contents");
  await act("present", { id: talk });
  await page.locator('.show [data-do="print"]').click();
  await until(() => page.evaluate(() => !!window.printed));
  await page.emulateMedia({ media: "print" });
  const widths = await page.locator("#print .slide").evaluateAll(slides => slides.map(s => [s.offsetWidth, s.scrollWidth]));
  assert.deepEqual(widths, Array(4).fill([390, 390]));
  if (browser === "chromium") assert.deepEqual(await paper(page), Array(4).fill("320×180"));
});

const paper = async page => {
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
  return [...pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(([, ...size]) => size.map(points => Math.round(points / 72 * 25.4)).join("×"));
};

test("paper shows the chosen document alone, with pictures that were still loading", async (t) => {
  const { page, add, upload, open, act } = await room(t), picture = await upload("Map.png", fs.readFileSync("src/web/icon-192.png")), text = await add("document", "Report", null, { body: `# Report\n\nBefore.\n\n![[#${picture}]]\n\nAfter.` }), talk = await add("document", "Talk", null, { body: TALK });
  await page.route("**/file**", async (route) => { await new Promise((next) => setTimeout(next, 700)); await route.continue(); });
  await open("contents");
  const name = await page.title(), shown = () => page.evaluate(() => [...document.body.children].filter((each) => getComputedStyle(each).display !== "none" && each.getBoundingClientRect().height).map((each) => each.id || each.className));
  await act("print-text", { id: text });
  await until(() => page.evaluate(() => !!window.printed));
  await page.emulateMedia({ media: "print" });
  assert.deepEqual([await page.evaluate(() => window.printed.every((width) => width > 0) && window.printed.length), await page.title(), await shown()], [1, "Report", ["print"]]);
  assert.deepEqual(await page.locator("#print h1").allTextContents(), ["Report"], "its own title is not said twice");
  assert.equal(await page.locator("#print").evaluate((sheet) => getComputedStyle(sheet).transitionProperty), "none");
  assert.equal(await page.locator("#print").evaluate((sheet) => getComputedStyle(sheet).color), "rgb(21, 22, 28)", "dark on white, whatever the theme");
  if (browser === "chromium") assert.deepEqual(await paper(page), ["210×297"]);
  await page.evaluate(() => { dispatchEvent(new Event("afterprint")); window.printed = null; });
  assert.deepEqual([await page.locator("#print").count(), await page.title(), (await shown()).includes("app")], [0, name, true]);
  await act("present", { id: talk });
  await page.locator(".show .slide").waitFor();
  await page.locator('[data-do="print"]').dispatchEvent("click");
  await until(() => page.evaluate(() => !!window.printed));
  assert.deepEqual([await page.locator("#print .slide").count(), await shown()], [4, ["print"]]);
  if (browser === "chromium") assert.deepEqual(await paper(page), Array(4).fill("320×180"));
  await page.evaluate(() => dispatchEvent(new Event("afterprint")));
  assert.deepEqual([await page.title(), await page.locator(".show").count()], [name, 1]);
});

// ── Learning ────────────────────────────────────────────────

/** A branch with a text to read and four cards of every kind. */
async function school(t, options) {
  const own = await room(t, options), { page, add } = own, ice = await add("topic", "Ice"), text = await add("note", "The text", ice, { body: "A text to read." });
  const cards = await add("document", "The cards", ice, { body: `Firn :: Old snow, see [[#${text}]]\n\n### Question: Which are right?\n\n- [x] this\n- [ ] that\n- [x] those\n\n### Exercise: Add\n\n1 + 1\n\nSolution: 2` });
  await page.addInitScript(() => { Math.random = () => .999; });
  const front = () => page.locator(".st-front").innerText(), at = () => page.locator(".st-at").textContent(), begin = () => page.locator('.ln-go [data-act="learn-start"]').click();
  return { ...own, ice, text, cards, front, at, begin };
}

test("another learning branch starts at its heading and a refresh keeps the current place", async t => {
  const { page, open, add, ice, seen } = await school(t, { phone: true });
  for (let k = 0; k < 18; k++) await add("note", "Study " + k, ice, { body: "Read this." });
  const path = page.locator(".learn-page"), position = () => path.evaluate(el => el.scrollTop);
  await open("learn", ".ln-now");
  const addCards = path.locator('[data-act="learn-add"]');
  await addCards.press("Enter");
  await page.locator("#menu").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await focus(page), "learn-add");
  await path.evaluate(el => { el.scrollTop = 320; });
  const before = await position();
  assert.ok(before > 100);
  await seen();
  assert.equal(await position(), before);
  await open(`learn/${ice}`, ".ln-head");
  // The old paragraph ends in "practice", also a case-insensitive match for "Ice".
  await page.locator(`.learn-page[data-branch="${ice}"] .ln-head bdi`, { hasText: /^“Ice”$/ }).waitFor();
  assert.equal(await position(), 0);
  assert.equal(await focus(page), "learn-add", "the branch keeps focus on its header action");
});

test("a branch is a path: read, mark, go on, and see what changed since", async (t) => {
  const { page, add, change, open, seen, texts, ice, text } = await school(t), second = await add("note", "Another text", ice, { body: "More." }), figures = () => texts(".ln-now dd");
  await open(`learn/${ice}`);
  await page.locator(".ln-now").waitFor();
  assert.deepEqual([await figures(), await texts(".page-head p")], [["0", "3", "0 of 3", "0 of 2"], ["“Ice” Read the material, then practice. Your progress is private and does not change the entries."]]);
  assert.deepEqual([await texts(".ln-next"), await texts(".ln-cards"), await texts(".ln-state")], [["Start reading: Another text"], ["2 Cards, 1 Exercise"], ["0 of 2 read · 0 of 3 mastered"]]);
  await page.locator(".ln-next").click();
  await page.locator("#editor #ed-title").waitFor();
  await page.locator(".ln-next", { hasText: "Mark as read and continue" }).click();
  await page.locator(`.ln-step.active [data-id="${text}"]`).first().waitFor();
  assert.deepEqual([(await figures())[3], await page.locator(".ln-step.read").count()], ["1 of 2", 1]);
  await page.locator(`[role="checkbox"][data-id="${text}"]`).click();
  await until(async () => (await figures())[3] === "2 of 2");
  await page.waitForTimeout(1100);
  await change(second, { body: "Even more." });
  await seen();
  assert.deepEqual([await texts(".ln-open em"), await page.locator(".ln-next").count()], [["changed since then"], 0]);
  await page.locator(`[role="checkbox"][data-id="${text}"]`).click();
  await until(async () => (await figures())[3] === "1 of 2");
  await page.reload();
  await until(async () => (await figures())[3] === "1 of 2", "kept on the server");
});

test("a sitting needs no pointer, and everything on it speaks the language of the interface", async (t) => {
  const { page, call, id, texts, open, ice, front, at, begin } = await school(t), said = () => page.locator(".st-options label").evaluateAll((all) => all.map((each) => [each.className, each.dataset.said ?? ""]));
  await open(`learn/${ice}`, ".ln-go .primary");
  await begin();
  assert.deepEqual([await front(), await at(), await focus(page)], ["Firn", "0 of 3", "show"]);
  await page.keyboard.press("Enter");
  assert.deepEqual([await focus(page), (await texts(".st-grades button"))[0], await texts(".st-from")], ["good", "Againright away", ["Ice › The cards"]]);
  // A reference in a card is a word; it does not open its entry somewhere below.
  const link = await page.locator(".st-back .ref-inline").boundingBox();
  await page.mouse.click(link.x + 3, link.y + 3);
  assert.equal(await page.locator("#editor #ed-title").count(), 0);
  await page.locator('[data-grade="good"]').focus();
  await page.keyboard.press("Enter");
  await until(async () => await front() === "Which are right?");
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  await page.keyboard.press("Enter");
  assert.deepEqual([await said(), await focus(page)], [[["right", "correct"], ["wrong", "incorrect"], ["right", "also correct"]], "again"]);
  assert.equal(await page.locator(".st-options label").first().evaluate((label) => getComputedStyle(label, "::after").content.replace("attr(data-said)", JSON.stringify(label.dataset.said))), '"correct"');
  await page.keyboard.press("1");
  await until(async () => await front() === "Add");
  assert.deepEqual([await focus(page), await at()], ["textarea", "1 of 3"]);
  await page.keyboard.type("1 + 1 = 2");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  assert.deepEqual([await page.locator(".st-card textarea").inputValue(), await page.locator(".st-back").innerText()], ["1 + 1 = 2", "2"]);
  await page.keyboard.press("3");
  await until(async () => await front() === "Which are right?", "what was forgotten comes back");
  for (const key of ["1", "3", "Enter"]) await page.keyboard.press(key);
  assert.equal(await focus(page), "good");
  await page.keyboard.press("Enter");
  await page.locator(".st-end").waitFor();
  assert.deepEqual([await texts(".st-end p"), await focus(page), await page.locator("[role=progressbar]").getAttribute("aria-valuenow")], [["Completed 3 Cards, repeats: 1. Today’s cards will return when they are due for review."], "close", "3"]);
  await page.keyboard.press("Enter");
  await page.locator(".sitting").waitFor({ state: "detached" });
  assert.match((await texts(".ln-go p"))[0], /^You’ve reviewed all cards due today\. Next review on \w+ \d+\.$/);
  assert.equal(Object.keys((await call("GET", `/api/projects/${id}/learning`)).cards).length, 3);
});

test("nothing is lost and nobody is left in the dark when learning meets an error", async (t) => {
  const { page, add, items, remove, open, act, seen, texts, ice, front, at, begin } = await school(t), fail = (url, method) => page.route(url, (route) => (route.request().method() === method ? route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"The disk is full"}' }) : route.fallback()));
  await fail("**/learning", "GET");
  await open(`learn/${ice}`);
  await page.locator(".notice-state.error").waitFor();
  assert.match(await page.locator(".notice-state").innerText(), /could not be loaded[\s\S]*The disk is full/);
  await page.unroute("**/learning");
  await page.locator("[data-retry]").click();
  await begin();
  // A grade that could not be stored: the message lies above the card, which stays for another try.
  await fail("**/learning/card", "PUT");
  await page.keyboard.press("Enter");
  await page.keyboard.press("3");
  await page.locator("#toast.error").waitFor();
  assert.ok(await page.locator("#toast").evaluate((toast) => { const { x, y, width, height } = toast.getBoundingClientRect(); return toast.contains(document.elementFromPoint(x + width / 2, y + height / 2)); }), "the message can be read");
  assert.deepEqual([await front(), await at()], ["Firn", "0 of 3"]);
  await page.unroute("**/learning/card");
  await page.keyboard.press("3");
  await until(async () => await at() === "1 of 3");
  assert.equal(await page.locator("#toast").count(), 1, "and there is room for the next one");
  await page.keyboard.press("Escape");
  await page.locator(".sitting").waitFor({ state: "detached" });
  // An entry that disappears takes its waiting cards along.
  const late = await add("document", "Late", ice, { body: "Moraine :: Rubble" });
  await seen();
  await begin();
  await until(async () => await at() === "0 of 3");
  const gone = await front() === "Moraine" ? (await items()).find(({ title }) => title === "The cards").id : late;
  await remove(gone);
  await seen();
  for (let n = 0; n < 4 && !await page.locator(".st-end").count(); n++) {
    if (await page.locator(".st-card textarea").count()) await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const before = await at();
    await page.keyboard.press("3");
    await until(async () => await page.locator(".st-end").count() || await at() !== before);
  }
  assert.match((await texts(".st-end p"))[0], gone === late ? /^Completed 2 Cards\./ : /^Completed one card\./);
  await page.keyboard.press("Escape");
  await page.locator(".sitting").waitFor({ state: "detached" });
  // A card of one's own stays in the dialog until it is stored.
  await act("learn-write");
  await page.locator("#lw-front").fill("What is ablation?");
  await page.locator("#lw-back").fill("## In short\n\nLoss");
  await fail("**/items", "POST");
  await page.locator('#dialog [value="go"]').click();
  await until(async () => /The disk is full/.test(await page.locator("body").innerText()));
  assert.deepEqual([await page.locator("#lw-front").inputValue(), await page.locator("#dialog").evaluate((dialog) => dialog.open)], ["What is ablation?", true]);
  await page.unroute("**/items");
  await page.locator('#dialog [value="go"]').click();
  await until(async () => /Saved 1 Card\./.test(await page.locator("#dialog .hint").innerText()));
  assert.deepEqual([await page.locator("#lw-front").inputValue(), await focus(page)], ["", "lw-front"]);
  await page.locator("#lw-front").fill("And accumulation?");
  await page.locator("#lw-back").fill("Gain");
  await page.locator('#dialog [value="last"]').click();
  await until(async () => !(await page.locator("#dialog").evaluate((dialog) => dialog.open)));
  assert.equal((await items()).find(({ title }) => title === "Flashcards: Ice").body.trim(), "### Question: What is ablation?\n\n#### In short\n\nLoss\n\n### Question: And accumulation?\n\nGain");
});

test("a confirmed card cannot be submitted twice after a failed refresh", async t => {
  const { page, open, add, id, act, items } = await room(t, { context: { serviceWorkers: "block" } });
  const ice = await add("topic", "Ice");
  await add("note", "Field notes", ice, { body: "An observation" });
  await open(`learn/${ice}`, ".ln-now");
  for (const word of ["Ablation", "Accumulation", "Snow"]) {
    await act("learn-write");
    await page.locator("#lw-front").fill(word);
    await page.locator("#lw-back").fill("An answer");
    await page.route(new RegExp("/api/projects/" + id + "(?:[?].*)?$"), route => route.fulfill({ status: 500, json: { error: "Refresh failed" } }), { times: 1 });
    await page.locator('#dialog [value="go"]').click();
    await page.getByText("Refresh failed", { exact: true }).waitFor();
    await page.locator("#dialog").waitFor({ state: "hidden", timeout: 2000 });
  }
  const decks = (await items()).filter(entry => entry.title === "Flashcards: Ice");
  assert.equal(decks.length, 1);
  assert.deepEqual(decks[0].body.match(/### Question: .+/g), ["### Question: Ablation", "### Question: Accumulation", "### Question: Snow"]);
});

test("progress can be taken along, brought back and forgotten", async (t) => {
  const { page, call, id, open, act, texts, ice, front, begin } = await school(t), known = async () => { const { cards, read } = await call("GET", `/api/projects/${id}/learning`); return [Object.keys(cards).length, Object.keys(read).length]; };
  await open(`learn/${ice}`, ".ln-now");
  await page.locator('[role="checkbox"]').click();
  await page.locator(".ln-step.read").waitFor();
  await begin();
  await page.keyboard.press("Enter");
  await page.keyboard.press("4");
  await until(async () => await front() !== "Firn");
  await page.keyboard.press("Escape");
  assert.equal(await focus(page), "learn-start", "back at the button that began it");
  const [saved] = await Promise.all([page.waitForEvent("download"), act("learn-save")]);
  // WebKit normalizes spaces in the suggested filename on Linux.
  assert.equal(saved.suggestedFilename(), browser === "webkit" ? "Learning_progress_Glacier.json" : "Learning progress Glacier.json");
  const file = await saved.path();
  await act("learn-reset");
  assert.match(await page.locator("#dialog[open]").innerText(), /under “Ice” \(2 Entries\)/);
  await page.locator('#dialog [value="go"]').click();
  await until(async () => (await known()).join() === "0,0");
  await until(async () => (await texts(".ln-now dd"))[3] === "0 of 1");
  const choose = async (file) => { const [chooser] = await Promise.all([page.waitForEvent("filechooser"), act("learn-import")]); await chooser.setFiles(file); };
  await choose({ name: "wrong.json", mimeType: "application/json", buffer: Buffer.from("not json") });
  await until(async () => (await texts("#toast"))[0] === "Invalid learning progress file.");
  await choose({ name: "progress.json", mimeType: "application/json", buffer: fs.readFileSync(file) });
  await page.locator('#dialog [value="go"]').click();
  await until(async () => (await known()).join() === "1,1");
  await until(async () => (await texts("#toast"))[0] === "Restored 2, skipped 0.");
  assert.equal((await texts(".ln-now dd"))[3], "1 of 1");
});

test("every page of this part fits a phone", async (t) => {
  const { page, add, open, ice, begin } = await school(t, { phone: true });
  await add("document", "A document with a title that is much longer than any phone is wide, and then some", ice, { body: TALK });
  for (const [at, wait] of [["contents", ROW], ["compose", ".cp-sheet h1"], [`learn/${ice}`, ".ln-now"]]) {
    await open(at, wait);
    assert.deepEqual(await page.evaluate(() => { const view = document.querySelector("#view > *"); return [document.documentElement.scrollWidth <= innerWidth, view.scrollWidth <= view.clientWidth]; }), [true, true], at);
  }
  await begin();
  await page.locator('[data-do="show"]').tap();
  assert.ok(await page.locator(".st-grades button").evaluateAll((all) => all.every((each) => { const { left, right, height, bottom } = each.getBoundingClientRect(); return left >= 0 && right <= innerWidth && height >= 44 && bottom <= innerHeight; })), "four grades within reach of a thumb");
});

test("U03/U04: retry after a lost response files one document", async t => {
  const { page, open, ice, documents, button } = await desk(t);
  await open(`compose/${ice}`);
  const route = "**/api/projects/*/items";
  await page.route(route, async intercepted => {
    await intercepted.fetch();
    await intercepted.abort();
  });
  await button("compose-file").click();
  await until(async () => (await documents()).length === 1);
  await page.locator("#toast").getByText(/connection/i).first().waitFor();
  await page.unroute(route);
  await button("compose-file").click();
  await page.locator("#editor #ed-title").waitFor();
  assert.equal((await documents()).length, 1);
});

test("U04: typing while filing a document leaves the newer draft editable", async t => {
  const { page, open, ice, title, documents, button } = await desk(t);
  await open(`compose/${ice}`);
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  await page.route("**/api/projects/*/items", async route => {
    const response = await route.fetch();
    await waiting;
    await route.fulfill({ response });
  });
  await button("compose-file").click();
  await until(async () => (await documents()).length === 1);
  await title.fill("Newer draft");
  finish();
  await page.locator("#toast").getByText(/Document created/).first().waitFor();
  await page.reload();
  await title.waitFor();
  assert.equal(await title.inputValue(), "Newer draft");
});

test("U04/U09: a confirmed document cannot take back a newer navigation that is still loading", async t => {
  const { page, open, ice, documents, button, title } = await desk(t);
  await open(`compose/${ice}`);
  await title.fill("Keep the chosen destination");
  const saved = Promise.withResolvers(), arrived = Promise.withResolvers();
  let navigating = false;
  await page.route("**/api/projects/*/items", async route => {
    const response = await route.fetch();
    await saved.promise;
    await route.fulfill({ response });
  });
  await page.route(/\/api\/projects\?generation=1$/, async route => {
    navigating = true;
    await arrived.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await button("compose-file").click();
    await until(async () => (await documents()).length === 1);
    await page.evaluate(async () => { window.visiting = (await import("/core.js")).go("integrations"); });
    await until(() => navigating);
    saved.resolve();
    await page.locator("#toast").getByText(/Document created/).first().waitFor();
    assert.equal(new URL(page.url()).hash, "#/integrations");
    // The form is still visible until the chosen page has arrived.
    await title.fill("Typed while the page was loading");
  } finally { saved.resolve(); arrived.resolve(); }
  await page.evaluate(() => window.visiting);
  await page.locator("[data-section=direct]").waitFor();
  assert.equal(await page.locator("#editor #ed-title").count(), 0);
  assert.deepEqual((await documents()).map(entry => entry.title), ["Keep the chosen destination"]);
  await open(`compose/${ice}`);
  assert.equal(await title.inputValue(), "Typed while the page was loading");
});

test("P01/U01: a response from before a restore never discards the only remaining draft", async t => {
  const { page, open, call, ice, documents, title } = await desk(t);
  await call("POST", "/api/backups/create", {});
  const { backups: [{ id }] } = await call("GET", "/api/backups");
  await open(`compose/${ice}`);
  const initial = page.url(), draft = "Only in the previous workspace";
  await title.fill(draft);
  const saved = Promise.withResolvers();
  await page.route("**/api/projects/*/items", async route => {
    const response = await route.fetch();
    await saved.promise;
    await route.fulfill({ response });
  });
  try {
    await page.evaluate(async () => { window.filed = (await import("/core.js")).ACTIONS["compose-file"](); });
    await until(async () => (await documents()).length === 1);
    const { confirmation } = await call("POST", "/api/backups/preview", { id });
    await call("POST", "/api/backups/restore", { id, confirmation });
  } finally { saved.resolve(); }
  await page.evaluate(() => window.filed);
  assert.deepEqual(await documents(), []);
  assert.equal(page.url(), initial);
  assert.equal(await page.locator("#cp-rescue").inputValue(), draft);
  await page.reload();
  assert.equal(await page.locator("#cp-rescue").inputValue(), draft);
});

test("U04: a failed board refresh after a confirmed write leaves one document", async t => {
  const { page, open, id, ice, documents, button } = await desk(t);
  await open(`compose/${ice}`);
  let failed = false, writes = 0;
  await page.route("**/api/projects/*/items", async route => {
    const response = await route.fetch();
    writes++;
    await page.route("**/api/projects/" + id, async get => {
      failed = true;
      await get.abort();
    }, { times: 1 });
    await route.fulfill({ response });
  });
  await button("compose-file").click();
  await until(() => failed);
  await page.locator("#editor #ed-title").waitFor();
  assert.equal(writes, 1);
  assert.equal((await documents()).length, 1);
});

test("U03/U04: a compose retry after reload confirms the same document, including its creation time", async t => {
  const { page, open, ice, documents, button, title } = await desk(t);
  await open(`compose/${ice}`);
  await title.fill("Document to keep");
  const route = "**/api/projects/*/items";
  await page.route(route, async intercepted => { await intercepted.fetch(); await intercepted.abort(); });
  await button("compose-file").click();
  await page.locator("#toast").getByText(/connection/i).first().waitFor();
  const [original] = await documents();
  await page.unroute(route);
  await page.reload();
  await title.waitFor();
  assert.equal(await title.inputValue(), "Document to keep");
  await button("compose-file").click();
  await page.locator("#editor #ed-title").waitFor();
  assert.deepEqual((await documents()).map(({ id, body }) => [id, body]), [[original.id, original.body]]);
});

test("P01/U01: a restored generation cannot reuse the source selection or target of a document draft", async t => {
  const { page, open, ice, title, documents } = await desk(t);
  await open(`compose/${ice}`);
  await title.fill("Keep the old title");
  await page.evaluate(async () => {
    const { S } = await import("/core.js");
    S.data.generation++;
    (await import("/contents/compose.js")).render(document.querySelector("#view"));
  });
  assert.equal(await page.locator('[data-act="compose-file"]').count(), 0);
  assert.match(await page.locator("#cp-rescue").inputValue(), /Keep the old title/);
  assert.equal((await documents()).length, 0);
});

test("K01/UI-2: a collection cannot replace a document edited after the draft was opened", async t => {
  const { page, add, open, act, button, change, entry, seen, ice, firn } = await desk(t);
  const target = await add("document", "Own", ice, { body: `Old text.\n\n## Source entries\n\nAs of 2026-01-01T00:00:00Z, Composition\n\n- [[#${firn}]] Firn\n` });
  await open("contents");
  await act("compose-again", { id: target });
  await page.locator(".compose h1", { hasText: "Update document" }).waitFor();
  await change(target, { body: "Changed after opening" });
  await seen();
  await button("compose-file").click();
  await until(async () => await page.locator("#dialog[open]").count() || (await entry(target)).body !== "Changed after opening");
  assert.equal((await entry(target)).body, "Changed after opening");
  await page.locator("#dialog h2", { hasText: "Replace the newer text?" }).waitFor();
  await change(target, { body: "Even newer" });
  await page.locator('#dialog [value="go"]').click();
  await page.locator("#toast").getByText(/changed|again|revision/i).first().waitFor();
  assert.equal((await entry(target)).body, "Even newer");
});
