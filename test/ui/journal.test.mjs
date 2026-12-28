// The journal of a project: writing and reading it, how the knowledge developed, and the technical log.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { astwerk, until } from "./page.mjs";

const HOUR = 3_600_000, NO = { status: 500, contentType: "application/json", body: '{"error":"Not now."}' };

/** A project of its own at a section of its control center. */
async function journal(t, { section = "diary", name = "Archive", ...more } = {}) {
  const own = await astwerk(t, more), { page, call, app, base } = own, { id } = await call("POST", "/api/projects", { name }), url = `/api/projects/${id}`;
  const add = (title, fields = {}) => call("POST", `${url}/items`, { kind: "note", title, ...fields });
  const edit = async (item, fields) => { const answer = await app.call("PATCH", `/api/items/${item}`, fields); return answer.status === 409 ? call("PATCH", `/api/items/${item}`, { ...fields, expected_revision: answer.body.details.current_revision }) : answer.body; };
  const erase = async (item) => call("DELETE", `/api/items/${item}?expected_revision=${(await call("GET", `${url}/rev`)).rev}`);
  const write = (day, markdown, more = {}) => call("PUT", `${url}/diary/edit`, { request_id: crypto.randomUUID(), day, markdown, ...more });
  const sql = (run) => { const db = new DatabaseSync(path.join(app.dir, "astwerk.db")); try { return run(db); } finally { db.close(); } };
  /** Events that changed no entry, the last one `minutes` ago, each that much older than the next. */
  const record = (count, minutes = 40, data = {}) => sql((db) => { const put = db.prepare("INSERT INTO history_events(project_id, at, operation, outcome, revision, changed, data) VALUES (?, ?, 'update_item', 'ok', 1, 1, ?)"); for (let k = count; k > 0; k--) put.run(id, new Date(Date.now() - k * minutes * 60_000).toISOString(), JSON.stringify({ channel: "mcp", actor: "Claude (MCP)", contentChanged: false, ...data })); });
  const ask = async (tool, args) => {
    const client = new Client({ name: "Helper", version: "1" }), transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`));
    await client.connect(transport);
    try { return JSON.parse((await client.callTool({ name: tool, arguments: args })).content[0].text); } finally { await transport.terminateSession(); await client.close(); }
  };
  const open = async (name = section) => { await page.goto(`${base}/#/p/${id}/control/${name}`); await page.locator(`.cc[data-section="${name || "overview"}"] .cc-body > *`).first().waitFor(); };
  const act = (name) => page.locator(`.cc [data-act="${name}"]`), save = () => page.locator("#dialog .accent").click(), field = page.locator("#diary-write"), focus = () => page.evaluate(() => { const { id, localName, className, dataset } = document.activeElement; return dataset.folderId ?? (id || className || localName); });
  const page_ = page.locator(".paper .md"), reads = async (words) => page_.filter({ hasText: words }).waitFor(), columns = () => page.locator("#diary .lib-column h3").allTextContents(), rows = (key) => page.locator(`[data-col="${key}"] .lib-folder span`).allTextContents();
  const entries = page.locator(".jr-entry"), said = async (part = ".jr-what") => (await page.locator(`.jr-entry ${part}`).allTextContents()).map((text) => text.trim()), logged = (words) => entries.filter({ hasText: words }).first().waitFor();
  return { ...own, id, url, add, edit, erase, write, sql, record, ask, open, act, save, field, focus, text: page_, reads, columns, rows, entries, said, logged };
}

// ── Pages ───────────────────────────────────────────────────

test("the cover leads to a blank first page, and what happened is summed up with its evidence", async (t) => {
  const { page, id, url, add, call, open, act, save, field, reads, columns } = await journal(t, { section: "" }), meta = page.locator(".diary-meta");
  await add("Fire of 1893", { body: "On a Tuesday." });
  await open("");
  await meta.first().filter({ hasText: "2 changes not written up yet" }).waitFor();
  await page.locator(".binding").click();
  await page.locator(".diary-empty").waitFor();
  assert.match(page.url(), new RegExp(`/p/${id}/control/diary$`));
  await act("diary-update").click();
  assert.match(await page.locator(".diary-evidence").innerText(), /E\d+ · You\s*Note “Fire of 1893” was added\.\s*On a Tuesday\.\s*Reason not documented\./);
  assert.equal(await page.locator(".diary-evidence button").count(), 0, "nothing leads away from what is being written");
  await field.fill("For the **archive** we plan a trial.");
  await save();
  await reads("archive");
  assert.deepEqual([await page.locator(".paper strong").textContent(), await page.locator(".diary-heading span").textContent(), await columns()], ["archive", "Daily summary · protected", ["Month", "Day", "Entry"]]);
  assert.match(await page.locator(".paper footer").textContent(), /^You · .* · Events in this version \d+/);
  await meta.first().filter({ hasText: "All events processed" }).waitFor();
  await act("diary-update").click();
  await page.locator("#toast", { hasText: "All events have been processed." }).waitFor();
  assert.equal((await call("GET", `${url}/diary/index`)).length, 1);
});

test("versions stay readable, the newest is written on, and a summary can be released", async (t) => {
  const { page, call, url, add, open, act, save, field, reads } = await journal(t);
  await add("One");
  await open();
  await act("diary-update").click();
  await field.fill("First version");
  await save();
  await reads("First version");
  await page.locator("[data-diary-edit]").click();
  assert.equal(await field.inputValue(), "First version");
  await field.fill("Second version");
  await page.locator("#diary-lock").uncheck();
  await save();
  await reads("Second version");
  assert.equal(await page.locator(".diary-heading span").textContent(), "Daily summary");
  await page.locator(".paper select").selectOption("1");
  await reads("First version");
  assert.deepEqual([await page.locator("[data-diary-edit]").count(), await page.locator(".diary-heading").innerText()].map(String).map((text) => /Archive|^0$/.test(text)), [true, true]);
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("[data-diary-download]").click()]);
  assert.match(download.suggestedFilename(), /^\d{4}-\d\d-\d\d-daily\.md$/);
  assert.equal(fs.readFileSync(await download.path(), "utf8"), "First version");
  await page.locator(".paper select").selectOption("2");
  await reads("Second version");
  assert.equal(await page.locator("[data-diary-edit]").count(), 1);
  assert.equal((await call("GET", `${url}/diary/index`))[0].revision, 2);
});

test("a page leads to the entries it names, and a saved copy has their titles", async (t) => {
  const { page, add, write, open, text, reads } = await journal(t), { id } = await add("Fire of 1893");
  await write("2026-07-01", `We asked the museum about [[#${id}]] and about [[#99999]].`);
  await open();
  await reads("We asked the museum about Fire of 1893 and about #99999 (not available).");
  const [saved] = await Promise.all([page.waitForEvent("download"), page.locator("[data-diary-download]").click()]);
  assert.equal(fs.readFileSync(await saved.path(), "utf8"), "We asked the museum about “Fire of 1893” and about (Entry #99999, not included).");
  await text.getByRole("button", { name: "Fire of 1893" }).click();
  await page.locator("#editor").waitFor();
  assert.equal(await page.locator("#ed-title").inputValue(), "Fire of 1893");
});

test("folders lead by year, month and day, with the mouse and the keys, and the place is remembered", async (t) => {
  const { page, write, open, reads, columns, rows, focus } = await journal(t);
  for (const day of ["2024-12-10", "2024-12-20", "2025-01-02", "2025-12-05"]) await write(day, `Text of ${day}`);
  for (const text of ["In the morning", "Later that day", "Text of 2025-12-31"]) await write("2025-12-31", text);
  await open();
  await reads("2025-12-31");
  assert.deepEqual([await columns(), await rows("year"), await rows("month"), await rows("day")], [["Year", "Month", "Day", "Entry"], ["2025", "2024"], ["December", "January"], ["31.", "5."]]);
  assert.deepEqual((await page.locator(".collection-entry").allTextContents()).map((text) => text.trim()), ["Personal entry · 1", "Personal entry · 2", "Personal entry · 3"]);
  await page.locator('[data-folder-id="2024"]').click();
  await reads("2024-12-20");
  assert.equal(await focus(), "2024");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focus(), "2024-12");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await reads("2024-12-10");
  await page.keyboard.press("Home");
  await reads("2024-12-20");
  await page.keyboard.press("End");
  await reads("2024-12-10");
  assert.equal(await page.locator('[data-folder-id="2024-12-10"]').evaluate((el) => { const e = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; }), false, "Alt and an arrow belong to the browser");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focus(), "select", "after the last column comes the version");
  await page.reload();
  await reads("2024-12-10");
});

test("a page keeps its older version and the focus while somebody else writes", async (t) => {
  const { page, add, write, open, reads, rows, focus } = await journal(t), first = await write("2026-12-01", "First words");
  await write("2026-12-01", "Second words", { entry: first.entry, stamp: first.stamp });
  await open();
  await reads("Second words");
  await page.locator(".paper select").selectOption("1");
  await reads("First words");
  await page.locator('[data-folder-id="2026-12-01"]').focus();
  await write("2026-12-05", "By somebody else");
  await add("The project has changed");
  await until(async () => (await rows("day")).length === 2);
  assert.deepEqual([(await page.locator(".paper .md").innerText()).trim(), await page.locator(".paper select").inputValue(), await focus()], ["First words", "1", "2026-12-01"]);
});

test("what was typed survives Esc, a failure and a conflict, and is given up only with Cancel", async (t) => {
  const { page, write, open, save, field, reads } = await journal(t, { quiet: /./ }), first = await write("2026-12-01", "First words"), failure = page.locator("#dialog [role=alert]");
  const edit = () => page.locator("[data-diary-edit]").click();
  await open();
  await reads("First words");
  await edit();
  await field.fill("A long text");
  await page.keyboard.press("Escape");
  await edit();
  assert.equal(await field.inputValue(), "A long text");
  await page.route("**/diary/edit", (route) => route.fulfill(NO));
  await save();
  await failure.filter({ hasText: "Not now." }).waitFor();
  await page.unroute("**/diary/edit");
  await write("2026-12-01", "By somebody else", { entry: first.entry, stamp: first.stamp });
  await save();
  const [download] = await Promise.all([page.waitForEvent("download"), failure.locator("button", { hasText: "Save draft as Markdown" }).click()]);
  assert.deepEqual([download.suggestedFilename(), fs.readFileSync(await download.path(), "utf8"), await field.inputValue()], ["2026-12-01-Draft.md", "A long text", "A long text"]);
  await page.locator("#diary-cancel").click();
  await page.locator("[data-act=diary-new]").click();
  assert.equal(await field.inputValue(), "", "a new entry begins empty");
  await field.fill("Slow");
  await page.route("**/diary/edit", async (route) => { await new Promise((next) => setTimeout(next, 300)); await route.fulfill(NO); });
  await save();
  await page.keyboard.press("Escape");
  await failure.filter({ hasText: "Not now." }).waitFor();
  assert.ok(await field.isEditable());
  assert.equal(await field.inputValue(), "Slow");
});

test("the days are those of the project, wherever somebody reads", async (t) => {
  const { page, add, open, act, field, save, reads, call, url } = await journal(t, { section: "rules" }), zone = page.locator("#diary-zone"), today = (timeZone) => new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date());
  await open();
  await zone.fill("Pacific/Kiritimati");
  await act("diary-zone").click();
  await page.locator("#toast", { hasText: "Time zone saved" }).waitFor();
  assert.equal((await call("GET", `${url}/diary/status`)).zone, "Pacific/Kiritimati");
  await zone.fill("Atlantis");
  await act("diary-zone").click();
  await page.locator("#toast.error").waitFor();
  await add("Early");
  await open("diary");
  await act("diary-new").click();
  const day = today("Pacific/Kiritimati");
  assert.equal(await page.locator("#diary-date").inputValue(), day);
  await field.fill("Already tomorrow");
  await save();
  await reads("Already tomorrow");
  assert.equal(await page.locator("#diary .collection-entry").count(), 1);
  assert.equal(await page.locator(".paper h2").first().textContent(), new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00Z`)));
  await page.locator(".development summary").click();
  await page.locator(".dev-list h3").first().waitFor();
  const clock = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "Pacific/Kiritimati" });
  assert.ok([0, 1].some((ago) => clock.format(Date.now() - ago * 60_000)) && (await page.locator(".dev-list small").first().textContent()).includes(clock.format(new Date((await call("GET", `${url}/diary/development`)).events[0].at))));
});

test("on a phone one column shows at a time and a tap leads to the next", async (t) => {
  const { page, write, open, reads } = await journal(t, { phone: true }), shown = () => page.locator("#diary .lib-column:visible").evaluateAll((all) => all.map((el) => el.dataset.col)), tap = (selector) => page.locator(selector).tap();
  for (const day of ["2024-12-10", "2025-01-02", "2025-12-31"]) await write(day, `Text of ${day}`);
  await open();
  await reads("2025-12-31");
  assert.deepEqual(await shown(), ["entry"]);
  await tap('[data-level-button="0"]');
  assert.deepEqual(await shown(), ["year"]);
  for (const [folder, next] of [["2025", "month"], ["2025-01", "day"], ["2025-01-02", "entry"]]) { await tap(`[data-folder-id="${folder}"]`); assert.deepEqual(await shown(), [next]); }
  await reads("2025-01-02");
  await tap(".development summary");
  assert.equal(await page.locator(".cc").evaluate((el) => el.scrollWidth - el.clientWidth), 0);
});

test("ten thousand days open at once, with one page fetched", async (t) => {
  const { page, id, sql, open, reads, columns } = await journal(t), asked = [];
  sql((db) => db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000) INSERT INTO journal_editions SELECT ?, date('2000-01-01', '+' || i || ' days'), 'daily', 1, 'f-' || i, '2026-01-01T10:00:00Z', 'Test', 'Study ' || i, 0, NULL, '[]', NULL FROM n").run(id));
  page.on("request", (request) => { if (request.url().includes("/diary/entry")) asked.push(request.url()); });
  await open();
  await reads(/Study 10000$/);
  assert.ok(await page.locator("#diary .lib-folder").count() < 80);
  assert.deepEqual([asked.length, (await columns()).length], [1, 4]);
  for (const key of ["year", "month", "day"]) await page.locator(`[data-col="${key}"] button`).first().press("End");
  await reads(/Study 1$/);
});

// ── Development ─────────────────────────────────────────────

test("the development tells changes in whole sentences, by the titles entries have", async (t) => {
  const { page, id, add, edit, ask, open } = await journal(t), list = page.locator(".dev-list"), topic = await add("Statics", { kind: "topic" });
  const larch = await add("Larch holds", { parent: topic.id, body: "Twelve metres." }), order = await add("Order beams", { kind: "task", parent: topic.id }), book = await add("Timber book", { kind: "source", url: "https://example.org/timber", parent: topic.id });
  await edit(larch.id, { body: "Fourteen metres.", title: "Larch holds more" });
  await ask("record_project_outcome", { project: id, kind: "decision", stage: "decided", text: "We build with larch.", rationale: "It holds.", items: [order.id], sources: [book.id], request_id: crypto.randomUUID() });
  await open();
  await page.locator(".development summary").click();
  await list.locator("section").nth(5).waitFor();
  const text = (await list.innerText()).replace(/\s+/g, " ");
  for (const sentence of ["Rationale It holds. We build with larch. Based on: “Timber book” Concerns: “Order beams”", "The text of “Larch holds more” was revised. It was renamed from “Larch holds” to “Larch holds more”. Previously Twelve Now: Fourteen metres.",
    "Task “Order beams” was added. Status: open."]) assert.ok(text.includes(sentence), `${sentence}\n\n${text}`);
  assert.doesNotMatch(text, /#\d/, "no entry is only a number");
  assert.match(await list.locator("del").innerText(), /Twelve/);
  assert.match(await list.locator("ins").innerText(), /Fourteen/);
  await list.locator(".dev-evidence summary").first().click();
  assert.match((await list.innerText()).replace(/\s+/g, " "), /Versions of “Timber book” Open source “Timber book”/);
  assert.equal(await page.locator(".dev-more").isVisible(), false, "there are no older events");
  await page.locator('.development [name="category"]').selectOption("outcomes");
  await until(async () => await list.locator("section").count() === 1);
  await list.locator(".jr-ref", { hasText: "Order beams" }).click();
  await until(async () => await page.locator("#ed-title").inputValue().catch(() => "") === "Order beams", "opened");
});

test("the choice, older events and the place stay while the project changes", async (t) => {
  const { page, add, erase, open } = await journal(t), sections = page.locator(".dev-list section"), more = page.locator(".dev-more"), within = page.locator('.development [name="within"]'), category = page.locator('.development [name="category"]');
  const topic = await add("Statics", { kind: "topic" });
  for (let k = 0; k < 55; k++) await add(`Task ${k}`, { kind: "task", parent: topic.id });
  await open();
  await page.locator(".development summary").click();
  await category.selectOption("work");
  await sections.nth(24).waitFor();
  await more.click();
  await sections.nth(49).waitFor();
  await page.locator(".dev-list").evaluate((el) => { el.scrollTop = 900; });
  await add("The project has changed", { kind: "task" });
  await sections.nth(50).waitFor();
  assert.deepEqual([await category.inputValue(), await page.locator(".development").evaluate((el) => el.open), await page.locator(".dev-list").evaluate((el) => el.scrollTop > 800)], ["work", true, true]);
  await page.route(/development\?.*before=/, (route) => route.fulfill(NO));
  await more.click();
  await page.locator(".dev-list .error-box", { hasText: "Not now." }).waitFor();
  assert.equal(await sections.count(), 51, "a failure takes nothing away");
  await page.unroute(/development\?.*before=/);
  await more.click();
  await sections.nth(55).waitFor();
  assert.equal(await page.locator(".dev-list .error-box").count(), 0);
  await within.selectOption(String(topic.id));
  await erase(topic.id);
  await until(async () => await within.inputValue() === "");
});

test("a topic on the map leads to its own development", async (t) => {
  const { page, base, id, add, open } = await journal(t), topic = await add("Statics", { kind: "topic" });
  await add("Outside");
  await add("Inside", { parent: topic.id });
  await page.goto(`${base}/#/p/${id}/topic/${topic.id}`);
  await page.getByRole("button", { name: "View changes in journal", exact: true }).click();
  await page.locator(".dev-list section").first().waitFor();
  assert.deepEqual([await page.locator('.development [name="within"]').inputValue(), await page.locator(".development").evaluate((el) => el.open)], [String(topic.id), true]);
  assert.doesNotMatch(await page.locator(".dev-list").innerText(), /Outside/);
  await open("vision");
  await open("diary");
  assert.equal(await page.locator(".development").evaluate((el) => el.open), false, "the next visit begins folded");
});

// ── Log ─────────────────────────────────────────────────────

test("the log says who changed what and why, and leads to what is still there", async (t) => {
  const { page, id, add, edit, erase, ask, open, said, logged, entries, act } = await journal(t, { section: "rules" }), topic = await add("Statics", { kind: "topic" }), order = await add("Order beams", { kind: "task", parent: topic.id }), gone = await add("Sketch");
  await edit(order.id, { status: "done" });
  await erase(gone.id);
  await ask("add_items", { project: id, purpose: "Keep the questions", reason: "They get lost", items: ["Who?", "When?", "Where?", "Why?"].map((title) => ({ title, kind: "task", parent: topic.id })) });
  await ask("record_project_outcome", { project: id, kind: "decision", stage: "planned", text: "We build with larch.", request_id: crypto.randomUUID() });
  await open();
  await logged("We build with larch.");
  assert.deepEqual((await said()).slice(0, 3), ["We build with larch.", "4 changes: 4 created", "Note “Sketch” deleted"]);
  assert.deepEqual([await page.locator(".jr-why").textContent(), await page.locator(".jr-summary").first().innerText()].map((text) => text.trim()), ["Keep the questions – They get lost", "Task “Who?” created\nTask “When?” created\nTask “Where?” created\nand 1 more"]);
  assert.match(await page.locator(".jr-day h3").textContent(), /^Today · \w+, \w+ \d+, \d{4}$/);
  const details = entries.nth(1).locator(".jr-more");
  await details.locator("summary").click();
  assert.deepEqual([await details.locator(".jr-list li").count(), (await details.locator(".jr-meta").innerText()).replace(/\d\d:\d\d [AP]M/, "now").replace(/\s+/g, " ")], [4, "Time now Channel AI app via MCP Program Helper Operations 1 · Entries added Version 7 Rationale Keep the questions – They get lost"]);
  assert.equal(await entries.nth(2).locator(".jr-ref.off").first().getAttribute("title"), "is in the trash");
  await entries.first().locator("summary").click();
  assert.match(await entries.first().locator(".jr-meta").innerText(), /1 · Conversation outcomes/, "no internal name");
  await details.locator('.jr-link[data-act="jr-open"]').first().click();
  await until(async () => await page.locator("#ed-title").inputValue().catch(() => "") === "Who?", "opened");
  await act("diary-inspect").click();
  assert.equal(JSON.parse(await page.locator("#dialog pre").textContent())[0].operation, "record_project_outcome");
  await page.locator("#dialog .btn").click();
  const [download] = await Promise.all([page.waitForEvent("download"), act("diary-json").click()]);
  assert.equal(JSON.parse(fs.readFileSync(await download.path(), "utf8")).length, 8);
});

test("journal details distinguish updating the daily summary from editing it", async t => {
  const { call, url, add, write, open, entries } = await journal(t, { section: "rules" });
  await add("Planting date");
  const { batch, through } = await call("GET", url + "/diary/context");
  const { day, entry, stamp } = await call("PUT", url + "/diary/update", { batch, through, markdown: "Planted." });
  await write(day, "Planted last week.", { entry, stamp });
  await open();
  for (const [index, operation] of ["edit_journal", "update_project_journal"].entries()) {
    const row = entries.nth(index);
    await row.locator("summary").click();
    assert.match(await row.locator(".jr-what").innerText(), /Journal saved/);
    assert.equal(await row.locator(".jr-meta dt", { hasText: "Operations" }).evaluate(el => el.nextElementSibling.innerText), "1 · " + operation);
  }
});

test("a choice narrows the log, lasts as long as the window and can be reset", async (t) => {
  const { page, add, edit, ask, id, open, said, logged, entries, act } = await journal(t, { section: "rules" }), note = await add("First");
  await edit(note.id, { title: "Second" });
  await ask("search", { project: id, query: "Second", purpose: "Look around" });
  await open();
  await logged("renamed");
  await page.locator("#jr-type").selectOption("created");
  await until(async () => (await said()).join() === "Note “First” created");
  await page.reload();
  await logged("created");
  assert.deepEqual([await page.locator("#jr-type").inputValue(), await said()], ["created", ["Note “First” created"]]);
  await act("jr-reset").click();
  await until(async () => await entries.count() > 1);
  assert.equal(await act("jr-reset").count(), 0);
  await page.locator("#jr-reads").check();
  await logged("Read: Project search");
  assert.match(await entries.first().innerText(), /Helper.*\s*Read: Project search\s*“?Look around”?\s*1 entry affected/);
  await page.locator("#jr-agent").selectOption("Du");
  await until(async () => (await said()).every((text) => !text.startsWith("Read")));
  await page.locator("#jr-range").selectOption("custom");
  await page.locator("#jr-from").fill("2020-01-01");
  await page.locator("#jr-to").fill("2020-01-02");
  await page.locator(".jr-empty", { hasText: "Nothing is recorded for this selection." }).waitFor();
  await page.locator("#jr-range").selectOption("today");
  await logged("renamed");
});

test("older entries, open details and the focus stay when something new is recorded", async (t) => {
  const { page, add, edit, record, open, entries, logged, act } = await journal(t, { section: "rules" }), note = await add("First"), top = entries.first(), summary = top.locator("summary");
  record(90);
  await open();
  await entries.nth(39).waitFor();
  await act("jr-more").click();
  await entries.nth(79).waitFor();
  assert.equal(await page.locator(".jr-day").evaluateAll((days) => new Set(days.map((el) => el.dataset.key)).size === days.length), true, "each day once");
  await edit(note.id, { title: "Second" });
  await logged("Second");
  assert.ok(await entries.count() > 80);
  await summary.click();
  await edit(note.id, { title: "Third" });
  await logged("Third");
  assert.deepEqual([await top.locator("details").evaluate((el) => el.open), await summary.evaluate((el) => el === document.activeElement)], [true, true], "the same entry, edited once more");
  await page.locator('.cc-tabs [data-section="vision"]').click();
  await page.locator(".journal").waitFor({ state: "detached" });
  await page.locator('.cc-tabs [data-section="rules"]').click();
  await entries.first().waitFor();
  assert.equal(await top.locator("details").evaluate((el) => el.open), true);
  await act("jr-more").click();
  await until(async () => await act("jr-more").count() === 0);
});

test("a log that cannot be read says so beside what is there and can be asked again", async (t) => {
  const { page, record, open, entries, act } = await journal(t, { section: "rules", quiet: /./ }), problem = page.locator(".journal .error-box");
  record(60);
  await page.route(/journal\?/, (route) => route.fulfill(NO));
  await open("vision");
  await page.locator('.cc-tabs [data-section="rules"]').click();
  await problem.filter({ hasText: "The log could not be loaded. Not now." }).waitFor();
  await page.unroute(/journal\?/);
  await act("jr-more").filter({ hasText: "Try again" }).click();
  await entries.nth(39).waitFor();
  await page.route(/journal\?/, (route) => route.fulfill(NO));
  await act("jr-more").click();
  await problem.waitFor();
  assert.equal(await entries.count(), 40);
  await page.unroute(/journal\?/);
  await act("jr-more").click();
  await entries.nth(60).waitFor();
  assert.equal(await problem.count(), 0);
});

test("the log claims nothing that was not recorded", async (t) => {
  const { page, id, url, sql, add, edit, call, ask, open, entries, said, logged } = await journal(t, { section: "rules" }), note = await add("Morning");
  for (let k = 0; k < 14; k++) await add(`Entry ${k}`);
  await edit(note.id, { body: "x" });
  await call("PUT", `${url}/scratchpad`, { body: "Evening", previous: "" });
  await ask("search", { project: id, query: "Entry" });
  const day = new Date(new Date().setHours(0, 0, 0, 0)).getTime() - 24 * HOUR;
  sql((db) => {
    const all = db.prepare("SELECT id FROM history_events WHERE project_id = ? ORDER BY id").all(id), place = db.prepare("UPDATE history_events SET at = ? WHERE id = ?");
    for (const [k, event] of all.entries()) place.run(new Date(day + (k < all.length - 2 ? 9 * HOUR + k * 60_000 : (k === all.length - 2 ? 18 : 19) * HOUR)).toISOString(), event.id);
    db.prepare("INSERT INTO history_events(project_id, at, operation, outcome, revision, changed, data) VALUES (?, ?, 'legacy_log', 'ok', 1, 1, '{}')").run(id, new Date(day + 20 * HOUR).toISOString());
  });
  await open();
  await logged("Entry 13");
  assert.deepEqual((await said(".jr-time")).slice(0, 3), ["08:00 PM", "06:00 PM", "09:16 AM"], "the scratchpad in the evening is no part of the edit in the morning");
  assert.match((await said())[1], /^Edit on the board: project state changed\./);
  assert.deepEqual([await entries.first().locator(".jr-who").innerText(), await entries.first().locator(".jr-who").getAttribute("title")], ["Unknown", "No name is recorded in the log"]);
  assert.match(await page.locator(".jr-day h3").first().textContent(), /^Yesterday · /);
  await page.locator("#jr-reads").check();
  await logged("Read: Project search");
  assert.match(await entries.filter({ hasText: "Read: Project search" }).innerText(), /14 entries affected/, "more than the twelve it lists");
});

test("the log keeps the recorded operations of older entries with no known channel", async t => {
  const { page, id, sql, open, said, logged } = await journal(t, { section: "rules" });
  sql(db => {
    const old = db.prepare("INSERT INTO history_events(project_id, at, operation, outcome, revision, changed, data) VALUES (?, ?, ?, 'ok', 1, ?, '{}')");
    old.run(id, new Date(Date.now() - HOUR).toISOString(), "update_work_rules", 1);
    old.run(id, new Date().toISOString(), "work_rules", 0);
  });
  await open();
  await logged("project state changed");
  await page.locator("#jr-reads").check();
  await page.locator(".jr-entry.read").first().waitFor();
  assert.ok((await said()).includes("Read: work_rules"));
  assert.ok((await said()).some(line => line.startsWith("update_work_rules: project state changed.")));
});

test("reasons are quoted in the language of the page, and nothing moves for those who want calm", async (t) => {
  const { page, id, ask, write, open, reads, logged } = await journal(t, { section: "rules", language: "de" }), quotes = () => page.locator(".jr-why q").first().evaluate((el) => [document.documentElement.lang, getComputedStyle(el).quotes]);
  await ask("add_items", { project: id, purpose: "Sammeln", items: [{ title: "A", kind: "note", parent: null }] });
  await write("2026-12-01", "Ruhe");
  await open();
  await logged("„A“ angelegt");
  assert.deepEqual(await quotes(), ["de", "auto"]);
  await open("diary");
  await reads("Ruhe");
  assert.ok(await page.locator(".paper .md").evaluate((el) => parseFloat(getComputedStyle(el).animationDuration)) < .001);
});
test("Work and Journal show the actual change past character 400, escape it and keep a batch of 108 reviewable", async t => {
  const { page, id, url, add, ask, open, call, app, project } = await journal(t);
  const topic = await add("Statik", { kind: "topic" }), other = await add("Logistics", { kind: "topic" });
  const start = "Identical introduction. ".repeat(40);
  const note = await add("Height", { parent: topic.id, body: start + "Twelve metres." });
  for (const batch of [50, 50, 7]) await ask("add_items", { project: id, items: Array.from({ length: batch }, (_, i) =>
    ({ kind: i % 2 ? "note" : "task", title: "Plan " + i, parent: other.id, body: "Prepare the scaffold for the inspection." })) });
  await ask("update_item", { id: note.id, expected_revision: note.item_revision, body: start + "Fourteen metres. <img src=x>", reason: "New survey" });
  const requested = [];
  page.on("request", r => { if (r.url().includes("/history/review")) requested.push(new URL(r.url()).searchParams.getAll("item")); });
  await open("work");
  const queue = page.locator(".review-queue:has(.review-line)"), row = queue.locator(".review-line", { hasText: "Height" });
  await row.locator("ins", { hasText: "Fourteen" }).waitFor();
  assert.equal(await row.locator("ins", { hasText: "<img src=x>" }).count(), 1);
  assert.match(await row.innerText(), /Helper \(MCP\)[\s\S]*Twelve[\s\S]*Fourteen[\s\S]*New survey/);
  assert.doesNotMatch(await row.innerText(), /Identical introduction\. Identical introduction\. Identical/);
  assert.equal(await row.locator("img").count(), 0);
  assert.equal(await queue.locator(".review-line").count(), 24);
  assert.equal(await queue.locator(".review-pages [role=status]").first().innerText(), "1–24 of 108");
  assert.match(await queue.locator("h4", { hasText: "Logistics" }).innerText(), /23 of 107/);
  assert.deepEqual(requested.map(list => list.length), [24]);
  await queue.getByRole("button", { name: "Next", exact: true }).first().click();
  await queue.locator(".review-pages [role=status]", { hasText: "25–48 of 108" }).first().waitFor();
  await queue.locator("[data-review-filter=branch]").selectOption(String(topic.id));
  await row.locator("del").waitFor();
  assert.equal(await queue.locator(".review-line").count(), 1);
  assert.deepEqual(await call("GET", `/api/projects/${project}/history/review?item=${note.id}`), [], "foreign IDs never return an excerpt");
  assert.equal((await app.call("GET", url + "/history/review?item=1.5")).status, 400);
  assert.equal((await app.call("GET", url + "/history/review?" + "item=1&".repeat(25))).status, 400);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await queue.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await row.click();
  await page.locator("#dialog .revision").first().waitFor();
  await page.keyboard.press("Escape");
  await open("diary");
  await page.locator(".development > summary").click();
  const list = page.locator(".dev-list");
  await list.locator("ins").first().waitFor();
  assert.match(await list.locator("ins").first().innerText(), /Fourteen/);
  assert.equal(await list.locator("img").count(), 0);
  const more = list.locator(".dev-extra").first();
  assert.equal(await more.evaluate(el => el.open), false);
  await more.locator("summary").click();
  assert.ok(await more.locator(".dev-change").first().isVisible());
  const batch = list.locator("section", { hasText: "50 changes: 50 created" }).first();
  assert.equal(await batch.locator(".dev-change").count(), 40);
  await batch.locator(".dev-extra summary").click();
  await batch.locator("[data-dev-page]").click();
  await batch.locator(".dev-change").nth(49).waitFor();
  assert.equal(await batch.locator(".dev-change").count(), 50);
  assert.equal(await batch.locator("[data-dev-page]").count(), 0);
  assert.equal((await app.call("GET", url + "/diary/development?offset=40")).status, 400);
  const event = (await call("GET", url + "/diary/development")).events.find(e => e.more);
  const filtered = await call("GET", url + "/diary/development?event=" + event.id + "&offset=20&category=work");
  assert.equal(filtered.events[0].changes.length, 5);
  assert.ok(filtered.events[0].changes.every(change => change.kind === "task"));
  assert.deepEqual((await call("GET", `/api/projects/${project}/diary/development?event=${event.id}&offset=20`)).events, []);
});
test("Work shows current AI assignments separately from changes awaiting review", async t => {
  const { page, ask, add, open } = await journal(t);
  const task = await add("Check roof load", { kind: "task", status: "open" });
  await ask("task_claim", { id: task.id, action: "claim", expected_work_revision: 0, expected_revision: task.item_revision, secret: "b".repeat(64) });
  await open("work");
  const section = page.locator(".cc-pending");
  await section.locator(".review-line").waitFor();
  assert.match(await section.innerText(), /Check roof load[\s\S]*In progress/);
  assert.equal(await page.locator(".review-queue").count(), 0);
  assert.doesNotMatch(await section.innerText(), /[a-f0-9]{64}/);
});
test("the summary itself and changes to it are visible in Work and in both Journal views", async t => {
  const { page, id, url, ask, open, call, act } = await journal(t);
  const first = "Safety check before removing the red beam on Friday.", next = "Safety check before removing the blue beam on Monday.";
  const [doc] = await ask("add_items", { project: id, items: [{ title: "Test", kind: "document", parent: null, description: first }] });
  await open("work");
  const change = page.locator(".review-queue .change-text");
  await change.getByText("Summary", { exact: true }).waitFor();
  assert.ok((await change.innerText()).includes(first));
  await ask("update_item", { id: doc.id, description: next, expected_revision: doc.item_revision });
  await page.reload();
  await change.locator("del").nth(1).waitFor();
  assert.match(await change.innerText(), /red[\s\S]*blue beam on [\s\S]*Friday[\s\S]*Monday/);
  assert.doesNotMatch((await change.locator("del, ins").allTextContents()).join(" "), /beam on/);
  const board = await call("GET", url + "/diary/context");
  assert.ok(board.events.some(event => event.changes.some(change => change.summaryPreview?.removed === "red beam on Friday")));
  await open("diary");
  await page.locator(".development > summary").click();
  await page.locator(".dev-list .change-text ins", { hasText: "blue" }).waitFor();
  await act("diary-update").click();
  await page.locator(".diary-evidence ins", { hasText: "blue" }).waitFor();
  await page.locator("#diary-write").fill("Updated the safety check before removing the beam.");
  await page.locator("#dialog .accent").click();
  await page.locator("#dialog").waitFor({ state: "hidden" });
});
test("Work and the log attribute a vision comparison to the completed AI edit even after a later manual edit", async t => {
  const { page, id, url, add, edit, ask, open, call, entries } = await journal(t);
  const task = await add("Scans", { kind: "task", status: "open" });
  const vision = url + "/context/vision", reference = "Keep the originals.";
  await call("PUT", vision, { expected_revision: (await call("GET", vision)).revision, vision: reference, confirmed: true });
  const { vision_key } = await ask("project_context", { project: id, view: "vision" });
  const approach = "Work on a copy of the archive.", result = "All originals remain intact.";
  const completed = await ask("update_item", { id: task.id, status: "done", expected_revision: task.item_revision,
    body: "Protected copies", vision_check: { vision_key, reference, approach, result, aligned: true } });
  assert.equal(completed.status, "done");
  await edit(task.id, { body: "Later human correction" });
  await open("work");
  const check = page.locator(".review-vision");
  await check.locator("summary").click();
  const line = page.locator(".review-line");
  assert.match(await line.innerText(), /Protected copies/);
  assert.match(await line.innerText(), /Edited again since then/);
  assert.doesNotMatch(await line.innerText(), /Later human correction/);
  for (const text of [reference, approach, result]) assert.ok((await check.innerText()).includes(text));
  await open("rules");
  const proof = page.locator(".jr-vision");
  await entries.filter({ has: proof }).locator(".jr-more summary").click();
  assert.equal(await proof.count(), 1);
  assert.deepEqual(await proof.locator("dd").allTextContents(), [reference, approach, result]);
});
