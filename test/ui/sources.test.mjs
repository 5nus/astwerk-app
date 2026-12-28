// Sources, merging duplicates, and copies saved in older versions.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { astwerk, until } from "./page.mjs";

/** A project with short ways to its entries, their sheets and the dialogs. */
async function desk(t, options) {
  const world = await astwerk(t, options), { page, call, project } = world, dialog = page.locator("#dialog[open]");
  const board = (id = project) => call("GET", `/api/projects/${id}`), entry = async (id) => (await board()).items.find((each) => each.id === id);
  const menu = (act) => async (name) => { await page.locator(`[data-act="${act}"]`).click(); await page.getByRole("menuitem", { name }).click(); };
  return { ...world, board, entry, dialog, sheet: page.locator("#editor"), toast: page.locator("#toast"), confirm: dialog.locator(".btn.primary"), failed: dialog.locator(".error-box"),
    gone: () => dialog.waitFor({ state: "detached" }), inProject: menu("project-menu"), inSheet: menu("ed-menu"),
    add: async (kind, title, fields) => (await call("POST", `/api/projects/${project}/items`, { kind, title, ...fields })).id,
    link: (from, to, relation = "supports") => call("POST", "/api/links", { from, to, relation }),
    /** What somebody else does in the meantime, without this page. */
    change: async (id, fields) => call("PATCH", `/api/items/${id}`, { ...fields, expected_revision: (await entry(id)).item_revision }),
    show: async (id) => { await page.evaluate(async (id) => (await import("/parts.js")).openItem(id), id); await page.locator(`#editor[data-id="${id}"] .ed-foot`).waitFor(); },
    focused: () => page.evaluate(() => { const el = document.activeElement; return el.dataset.act ?? (el.id || el.localName); }) };
}
const words = async (locator) => (await locator.innerText()).replace(/\s+/g, " ").trim();
const project = async (call, name, fields) => { const { id } = await call("POST", "/api/projects", { name }); return [id, (await call("POST", `/api/projects/${id}/items`, fields)).id]; };

test("a source says what is known, and editing changes only what was touched", async (t) => {
  const { page, open, add, show, entry, sheet, dialog, confirm, gone, focused } = await desk(t), sent = [];
  const van = { family: "Beethoven", given: "Ludwig", "dropping-particle": "van", suffix: "Jr." }, firm = { literal: "Müller, Meier & Co" };
  const id = await add("source", "Roots and water", { bibliography: { type: "article-journal", author: [van, firm], issued: "2021-04", "container-title": "Forest Papers", volume: "12", issue: "3", page: "45-67" } });
  page.on("request", (request) => { if (request.method() === "PATCH") sent.push(request.postDataJSON().bibliography); });
  await open("dashboard");
  await show(id);
  const panel = sheet.locator(".src-panel"), field = (key) => dialog.locator(`[data-bib="${key}"]`), edit = panel.locator('[data-act="src-edit"]');
  assert.equal(await words(sheet.locator(".src-cite")), "Ludwig van Beethoven Jr., Müller, Meier & Co April 2021 · Journal article · Forest Papers 12/3 · pages 45-67");
  assert.equal(await words(panel.locator("summary small")), "Beethoven and Müller, Meier & Co · 2021 · Forest Papers");
  await panel.locator("summary").click();
  assert.match(await words(panel.locator("dl")), /^Authors Ludwig van Beethoven Jr\.; Müller, Meier & Co Published April 2021 .* Publisher or imprint Unknown .* DOI Unknown Accessed Unknown$/);
  // Nothing changed, nothing sent.
  await edit.click();
  assert.deepEqual([await field("author").inputValue(), await field("issued").inputValue()], ["Beethoven, Ludwig\nMüller, Meier & Co", "2021-04"]);
  await confirm.click();
  await gone();
  assert.deepEqual(sent, []);
  // The parts a line cannot show stay with a name nobody touched.
  await edit.click();
  await field("author").fill("Beethoven, Ludwig\n\n  Müller, Meier & Co\nBerg, Jan");
  await field("page").fill("");
  await field("publisher").fill("Forest Press");
  await field("publisher").press("Enter");
  await gone();
  assert.deepEqual(Object.keys(sent[0]).sort(), ["author", "page", "publisher"]);
  const { bibliography: { author, publisher, page: pages, volume } } = await entry(id);
  assert.deepEqual(author, [van, firm, { family: "Berg", given: "Jan" }]);
  assert.deepEqual([publisher, pages, volume], ["Forest Press", undefined, "12"]);
  await panel.getByText("Forest Press").waitFor();
  assert.equal(await panel.evaluate((el) => el.open), true, "it stays open");
  assert.equal(await words(panel.locator("summary small")), "Beethoven et al. · 2021 · Forest Papers");
  assert.equal(await focused(), "src-edit");
});

test("details typed into a dialog outlast what changed in the meantime", async (t) => {
  const { page, open, add, show, change, entry, sheet, dialog, confirm, failed, gone } = await desk(t), id = await add("source", "Roots", { body: "Start", bibliography: { type: "book" } }), publisher = dialog.locator('[data-bib="publisher"]'), edit = sheet.locator('[data-act="src-edit"]');
  await open("dashboard");
  await show(id);
  await sheet.locator(".src-panel summary").click();
  // The own text that is only now being saved is no change by somebody else.
  await sheet.locator("#ed-doc").click();
  await sheet.locator("#ed-body").fill("Start and more");
  await edit.click();
  await publisher.fill("Forest Press");
  await confirm.click();
  await gone();
  const own = await entry(id);
  assert.deepEqual([own.body, own.bibliography.publisher], ["Start and more", "Forest Press"]);
  // Somebody else changes the entry: that is said once, and the next try keeps both.
  await edit.click();
  await publisher.fill("A long name typed by hand");
  await change(id, { title: "Roots, second edition" });
  await confirm.click();
  await failed.getByText("has changed in the meantime").waitFor();
  assert.equal(await publisher.inputValue(), "A long name typed by hand");
  // The next refusal has another reason.
  await page.route("**/api/items/*", (route) => route.fulfill({ status: 500, json: { error: "No room left." } }), { times: 1 });
  await confirm.click();
  await failed.getByText("No room left.").waitFor();
  assert.equal(await failed.count(), 1);
  await confirm.click();
  await gone();
  const { title, bibliography } = await entry(id);
  assert.deepEqual([title, bibliography.publisher, bibliography.type], ["Roots, second edition", "A long name typed by hand", "book"]);
});

test("details come from the web, and a better title is only offered", async (t) => {
  const { page, open, add, show, entry, sheet, toast, dialog, confirm } = await desk(t), id = await add("source", "example.org", { url: "https://example.org/roots" });
  let asked = 0, reply = { added: [], item: {} };
  await page.route("**/metadata", async (route) => { asked++; await new Promise((next) => setTimeout(next, 80)); await route.fulfill({ json: reply }); });
  await open("dashboard");
  await show(id);
  await sheet.locator(".src-panel summary").click();
  const button = sheet.locator('[data-act="src-fetch"]');
  // Pressing twice asks once.
  await button.dblclick();
  await toast.getByText("No new information was found.").waitFor();
  assert.equal(asked, 1);
  reply = { added: ["author", "issued"], suggestedTitle: "Roots & water", item: {} };
  await button.click();
  await dialog.getByText("Roots & water").waitFor();
  await dialog.getByRole("button", { name: "Keep your own title" }).click();
  await toast.getByText("Added: Authors, Date").waitFor();
  assert.equal((await entry(id)).title, "example.org");
  await button.click();
  await confirm.click();
  await until(async () => (await entry(id)).title === "Roots & water");
});

test("what a source supports leads both ways, and such a link is taken away with the keyboard and comes back", async (t) => {
  const { page, open, add, link, show, board, inSheet, sheet, toast, dialog, focused } = await desk(t), strip = sheet.locator(".link-strip button"), links = async () => (await board()).links.map(({ from, to, relation }) => `${from} ${relation} ${to}`);
  const roots = await add("source", "Roots and water"), note = await add("note", "Willows hold the bank");
  await link(roots, note);
  await open("dashboard");
  await show(note);
  assert.equal(await words(strip), "is supported by Roots and water");
  await strip.focus();
  await page.keyboard.press("Enter");
  await page.locator(`#editor[data-id="${roots}"] .link-strip button`, { hasText: "supportsWillows hold the bank" }).click();
  await page.locator(`#editor[data-id="${note}"]`).waitFor();
  await inSheet("Links …");
  await dialog.getByRole("button", { name: "Unlink" }).focus();
  await page.keyboard.press("Enter");
  await toast.getByText("Link removed").waitFor();
  assert.deepEqual([await links(), await strip.count()], [[], 0]);
  assert.notEqual(await focused(), "body", "the keyboard stays with the entry");
  await toast.getByRole("button", { name: "Undo" }).click();
  await strip.waitFor();
  assert.deepEqual(await links(), [`${roots} supports ${note}`]);
});

test("the overview narrows sources, keeps filters and forgets choices that are gone", async (t) => {
  const { page, base, open, add, inProject, project, dialog, toast } = await desk(t), count = dialog.locator(".src-count"), by = (key) => dialog.locator(`[data-f="${key}"]`), kept = dialog.getByLabel("Saved filters"), name = dialog.getByLabel("Filter name"), drop = dialog.locator("[data-drop]");
  const river = await add("topic", "River");
  await add("source", "Roots and water", { parent: river, bibliography: { type: "book", author: ["Tal, Eva"], issued: "1998" } });
  await add("source", "Banks", { bibliography: { type: "report", issued: "2021" } });
  await add("note", "Not a source");
  await fetch(`${base}/api/projects/${project}/files?name=levels.pdf`, { method: "POST", body: "%PDF-1.4\n%%EOF" });
  await open("dashboard");
  // Left over from a time when there was a thesis from 1999.
  await page.evaluate((project) => localStorage.setItem(`astwerk:sources:${project}`, '{"type":"thesis","year":"1999","topic":"999"}'), project);
  await inProject("Source overview…");
  assert.equal(await count.innerText(), "2 of 2 Sources");
  assert.deepEqual([await by("type").inputValue(), await by("year").inputValue(), await by("topic").inputValue()], ["", "", ""]);
  await by("topic").selectOption(String(river));
  assert.equal(await count.innerText(), "1 of 2 Sources");
  await by("topic").selectOption("");
  await by("files").check();
  assert.equal(await count.innerText(), "3 of 3 Sources");
  await by("files").uncheck();
  await by("gaps").selectOption("missing");
  assert.equal(await words(dialog.locator(".src-list")), "Banks 2021 · Report Author Unknown");
  // Enter saves the filter under its name and closes nothing.
  await name.fill("Gaps");
  await name.press("Enter");
  assert.deepEqual([await dialog.count(), await kept.inputValue()], [1, "Gaps"]);
  await kept.selectOption("");
  assert.deepEqual([await by("gaps").inputValue(), await count.innerText()], ["", "2 of 2 Sources"]);
  await by("q").fill("nowhere");
  assert.equal(await dialog.locator(".src-list").innerText(), "No source matches the filters.");
  await by("q").fill("EVA root");
  await by("q").press("Enter");
  assert.deepEqual([await dialog.count(), await count.innerText()], [1, "1 of 2 Sources"]);
  await kept.selectOption("Gaps");
  assert.deepEqual([await by("gaps").inputValue(), await by("q").inputValue()], ["missing", ""]);
  // Both are still there the next time, until the filter is deleted.
  await page.keyboard.press("Escape");
  await inProject("Source overview…");
  assert.equal(await by("gaps").inputValue(), "missing");
  await kept.selectOption("Gaps");
  await drop.click();
  assert.deepEqual([await kept.locator("option").count(), await drop.isDisabled()], [1, true]);
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; });
  await name.fill("Too much");
  await dialog.locator("[data-save]").click();
  await toast.getByText("Could not save this filter.").waitFor();
});

test("the overview shows a hundred at a time and is walked with the keyboard", async (t) => {
  const { page, open, add, inProject, dialog, sheet, focused } = await desk(t), rows = dialog.locator(".src-list button"), more = dialog.locator("[data-more]"), at = () => page.evaluate(() => document.activeElement.querySelector("b")?.textContent);
  for (let k = 0; k < 230; k++) await add("source", `Source ${String(k).padStart(3, "0")}`);
  await open("dashboard");
  await inProject("Source overview…");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 100);
  await more.press("Enter");
  assert.deepEqual([await rows.count(), await more.evaluate((el) => el === document.activeElement)], [200, true]);
  // The button goes with the last page; what is new comes next.
  await more.press("Enter");
  assert.deepEqual([await rows.count(), await more.count(), await at()], [230, 0, "Source 200"]);
  await page.keyboard.press("Tab");
  assert.equal(await at(), "Source 201");
  await dialog.locator('[data-f="q"]').fill("source 11");
  assert.deepEqual([await rows.count(), await more.count(), await focused()], [12, 0, "input"]);
  await rows.nth(3).press("Enter");
  await until(async () => (await sheet.locator("#ed-title").inputValue()) === "Source 112");
});

test("what the overview shows is exported as BibTeX and as CSL-JSON", async (t) => {
  const { page, open, add, inProject, dialog, toast } = await desk(t);
  await add("source", "Roots & water", { bibliography: { type: "article-journal", author: [{ family: "Berg", given: "Jan", "non-dropping-particle": "van der" }], issued: "2021-04-03", "container-title": "Forest Papers", DOI: "10.1234/roots.5" } });
  await add("source", "Banks", { bibliography: { type: "book", author: ["Tal, Eva"], issued: "1998" } });
  await open("dashboard");
  await inProject("Source overview…");
  const save = async (name) => { const [file] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name }).click()]); return [file.suggestedFilename(), await fs.readFile(await file.path(), "utf8")]; };
  const [json, all] = await save("CSL-JSON");
  assert.equal(json, "Garden.json");
  assert.deepEqual(JSON.parse(all).map(({ title, type }) => [title, type]).sort(), [["Banks", "book"], ["Roots & water", "article-journal"]]);
  // The notice is read above the dialog, which stays open.
  await toast.getByText(/^2 Sources exported \(as of .+\)$/).waitFor();
  assert.equal(await toast.evaluate((el) => el.matches("dialog[open] *")), true);
  await dialog.locator('[data-f="q"]').fill("jan");
  const [bib, one] = await save("BibTeX");
  assert.equal(bib, "Garden.bib");
  assert.match(one, /^@article\{[^]*author = \{van der Berg, Jan\}[^]*title = \{+Roots \\& water\}+[^]*doi = \{10\.1234\/roots\.5\}/m);
  assert.doesNotMatch(one, /Banks/);
  await toast.getByText(/^1 Source exported/).waitFor();
  await dialog.locator('[data-f="q"]').fill("nowhere");
  assert.equal(await dialog.locator("[data-export]:disabled").count(), 2);
});

test("two entries become one with everything that points to them, and two again", async (t) => {
  const { page, call, open, add, link, show, board, inSheet, dialog, sheet, toast } = await desk(t);
  const kept = await add("note", "Heat pump in an old house", { body: "Works with large radiators and a low flow temperature." }), other = await add("note", "Heat pump in an old house", { body: "Works with large radiators and a low flow temperature. Insulate the top floor first." });
  const source = await add("source", "Field study"), below = await add("note", "Measured in winter", { parent: other }), told = await add("note", "Told", { body: `See [[#${other}]].` });
  await link(source, other);
  const [near, there] = await project(call, "Neighbours", { kind: "note", title: "From next door", body: `Look at [[#${other}]] and [[#${other}]].` });
  const state = async () => { const { items, links } = await board(), [{ body }] = (await board(near)).items; return { body, links: links.map(({ from, to, relation }) => `${from} ${relation} ${to}`).sort(), items: items.map(({ id, title, body, parent }) => ({ id, title, body, parent })).sort((a, b) => a.id - b.id) }; };
  const before = await state(), of = ({ items }, id) => items.find((each) => each.id === id);
  await open("dashboard");
  await show(kept);
  await inSheet("Merge with …");
  assert.equal(await dialog.getByRole("button", { name: "Compare" }).isDisabled(), true);
  await page.locator("#mg-filter").fill("nowhere");
  await dialog.getByText("No matching entries.").waitFor();
  await dialog.locator(".pick", { hasText: "Probable duplicate" }).click();
  await dialog.getByRole("button", { name: "Compare" }).click();
  assert.match(await words(dialog.locator(".mg-verdict")), /^Probable duplicate · Same title/);
  assert.match(await words(dialog.locator(".mg-side.keep")), /^Stays Heat pump .* Works with large radiators and a low flow temperature\.$/);
  assert.match(await words(dialog.locator(".mg-plan")), /appended to the remaining one under the heading “Heat pump in an old house”\. Sub-entries move along: 1\. Links move along: 1\. “Heat pump in an old house” goes to the trash\./);
  const reference = dialog.getByRole("checkbox", { name: "Neighbours · 1 reference" });
  assert.equal(await reference.isChecked(), false);
  await reference.check();
  assert.deepEqual(await state(), before, "comparing changes nothing");
  await dialog.getByRole("button", { name: "Merge", exact: true }).click();
  await toast.getByText("Merged").waitFor();
  const after = await state();
  assert.equal(of(after, other), undefined);
  assert.match(of(after, kept).body, /^Works with large [^]*Heat pump in an old house[^]*Insulate the top floor first\.$/);
  assert.deepEqual([of(after, below).parent, of(after, told).body, after.links, after.body], [kept, `See [[#${kept}]].`, [`${source} supports ${kept}`], `Look at [[#${kept}]] and [[#${kept}]].`]);
  assert.equal(await sheet.getAttribute("data-id"), String(kept));
  await toast.getByRole("button", { name: "Undo" }).click();
  await toast.getByText("Merge undone").waitFor();
  assert.deepEqual(await state(), before);
  assert.ok(there);
});

test("choices of a comparison outlast a conflict, and Enter merges instead of linking", async (t) => {
  const { page, call, open, add, show, change, entry, board, inSheet, dialog, toast } = await desk(t), compare = dialog.getByRole("button", { name: "Compare" }), merge = dialog.getByRole("button", { name: "Merge", exact: true }), swap = dialog.getByRole("button", { name: "Swap direction" });
  const gate = await add("task", "Gate made of wood", { body: "Oak.", url: "https://example.org/oak" }), other = await add("task", "Gate made of metal", { body: "Steel.", url: "https://example.org/steel" }), inner = await add("task", "Choose hinges", { parent: gate });
  await change(other, { status: "done" });
  const [near] = await project(call, "Neighbours", { kind: "note", title: "From next door", body: `[[#${other}]]` });
  await open("dashboard");
  await show(gate);
  await inSheet("Merge with …");
  await dialog.locator(`[value="${other}"]`).first().check();
  await compare.click();
  assert.match(await words(dialog.locator(".mg-plan")), /Because the address, file or details differ, it is also kept as a sub-entry\./);
  const title = dialog.getByRole("radio", { name: "Gate made of metal" }), status = dialog.getByRole("radio", { name: "done" }), reference = dialog.getByRole("checkbox", { name: /Neighbours/ });
  await title.check();
  await status.check();
  await reference.check();
  await change(inner, { title: "Choose hinges that fit" });
  await merge.click();
  await dialog.getByText("The project has changed in the meantime.").waitFor();
  assert.deepEqual([await title.isChecked(), await status.isChecked(), await reference.isChecked()], [true, true, true]);
  // Every other refusal leads back to the question, too.
  await page.route("**/merge", (route) => (route.request().postDataJSON().preview ? route.continue() : route.fulfill({ status: 400, json: { error: "The text would be too long." } })));
  await merge.click();
  await dialog.getByText("The text would be too long.").waitFor();
  await page.unroute("**/merge");
  // Enter on a choice means the ordinary way to go on.
  await title.press("Enter");
  await toast.getByText("Merged").waitFor();
  const { title: called, status: now } = await entry(gate);
  assert.deepEqual([called, now, (await board()).links.length, (await board(near)).items[0].body], ["Gate made of metal", "done", 0, `[[#${gate}]]`]);
  // A branch goes nowhere but into its own child's parent.
  await show(inner);
  await inSheet("Merge with …");
  await dialog.locator(`[value="${gate}"]`).first().check();
  await compare.click();
  assert.match(await words(dialog.locator(".mg-side.keep")), /Gate made of metal/);
  assert.equal(await swap.isDisabled(), true);
});

test("duplicates are listed, related entries only on request, and a new one is noticed", async (t) => {
  const { page, open, add, board, inProject, dialog, toast } = await desk(t), wood = "Alders, willows and ash trees grow on the slope, with elder and hazel at its foot, and the ground stays wet all year round.";
  await open("dashboard");
  await inProject("Check for duplicates…");
  await dialog.getByText("No duplicates found.").waitFor();
  await page.keyboard.press("Escape");
  for (let k = 0; k < 2; k++) await add("note", "Level in March", { body: "One metre forty." });
  const first = await add("note", "Path along the water", { body: `${wood} The path runs above.` }), second = await add("note", "Path by the water", { body: `${wood} The path runs below, with a jetty.` });
  await add("note", "On the slope", { body: wood });
  await add("document", "Report on what grows", { body: `${wood} Dragonflies and kingfishers come to the old arm in summer, geese in winter.` });
  await page.reload();
  await inProject("Check for duplicates…");
  const pairs = dialog.locator(".mg-pair"), certain = await pairs.count(), group = dialog.locator(".mg-list h3");
  assert.equal(await group.first().innerText(), "Exact duplicate");
  assert.doesNotMatch(await words(dialog.locator(".mg-list")), /Related by topic/);
  await dialog.getByRole("button", { name: /^Also show related · \d+$/ }).click();
  await group.getByText("Related by topic · not a duplicate").waitFor();
  assert.ok(await pairs.count() > certain);
  await pairs.filter({ hasText: "Path along the water" }).filter({ hasText: "Path by the water" }).getByRole("button", { name: "Compare" }).click();
  const keep = await words(dialog.locator(".mg-side.keep h3"));
  await dialog.getByRole("button", { name: "Swap direction" }).click();
  await until(async () => (await words(dialog.locator(".mg-side.keep h3"))) !== keep);
  await dialog.getByRole("button", { name: "Keep both and link" }).click();
  await toast.getByText("Linked. Both entries stay.").waitFor();
  const { items, links } = await board();
  assert.deepEqual([items.filter(({ kind }) => kind !== "topic").length, links.length, [links[0].from, links[0].to].sort(), links[0].relation], [6, 1, [first, second].sort(), "relates"]);
  // Somebody writes down what is already there.
  await page.keyboard.press("n");
  await page.locator("#nw-title").fill("Path along the water");
  await page.locator("#nw-title").press("Enter");
  await toast.getByText("Something similar already exists: “Path along the water”").waitFor();
  await toast.getByRole("button", { name: "Compare" }).click();
  assert.match(await words(dialog.locator(".mg-verdict")), /Same title/);
});

test("New uses text labels only, for five kinds of entries, and never offers templates", async t => {
  const { page, open, dialog, add, show, base } = await desk(t);
  const doc = await add("document", "Minutes", { body: "The club chose oak boards." });
  await open("dashboard");
  await page.keyboard.press("n");
  await dialog.locator(".k-document").click();
  assert.equal(await dialog.locator(".kind-opt input").count(), 5);
  assert.equal(await dialog.locator(".kind-opt svg, #nw-template").count(), 0);
  await page.keyboard.press("Escape");
  await page.locator('[data-act="project-menu"]').click();
  assert.equal(await page.locator('#menu [data-act^="template-"]').count(), 0);
  await page.keyboard.press("Escape");
  await show(doc);
  await page.locator('[data-act="ed-menu"]').click();
  assert.equal(await page.locator('#menu [data-act^="template-"]').count(), 0);
  await page.keyboard.press("Escape");
  await page.locator('[data-act="new-project"]').first().click();
  assert.deepEqual(await page.locator("#np-structure option").allTextContents(), ["Start blank", "Garden"]);
  await page.keyboard.press("Escape");
  await page.goto(base + "/#/settings");
  await page.locator(".preferences").waitFor();
  assert.equal(await page.locator('[data-section="templates"], [data-section="legacy-copies"]').count(), 0);
});

test("copies saved by an older version can still be downloaded and deliberately removed", async t => {
  const { app, page, project, base, dialog, call } = await desk(t);
  const db = new DatabaseSync(path.join(app.dir, "astwerk.db"));
  try {
    db.prepare("INSERT INTO templates(kind, name, source_project, content, created_at, updated_at) VALUES ('document','Minutes',?,?, 'x','x')")
      .run(project, JSON.stringify({ body: "An earlier decision" }));
  } finally { db.close(); }
  await page.goto(base + "/#/settings");
  const copies = page.locator('[data-section="legacy-copies"]');
  const [file] = await Promise.all([page.waitForEvent("download"), copies.getByText("Download JSON").click()]);
  assert.equal(JSON.parse(await fs.readFile(await file.path(), "utf8")).content.body, "An earlier decision");
  await copies.getByText("Delete").click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal((await call("GET", "/api/templates")).length, 1);
  await copies.getByText("Delete").click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await copies.waitFor({ state: "detached" });
  assert.equal((await call("GET", "/api/templates")).length, 0);
});

test("names, dates and addresses are shown the way they are meant, in every language", async (t) => {
  const { page, open, add } = await desk(t), old = await add("source", "Letters", { bibliography: { type: "book", author: ["Pliny", "Tacitus", "Someone Else"], issued: { "date-parts": [[79, 8, 24]] } } }), encoded = await add("source", "Encoded", { url: "https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0" });
  await open("dashboard");
  const say = (id) => page.evaluate(async (id) => {
    const { item } = await import("/core.js"), { reference, sourcePanel } = await import("/files/sources.js"), host = document.createElement("div");
    host.innerHTML = `${reference(item(id)) || ""}${sourcePanel(item(id))}`;
    return { cited: host.querySelector(".src-cite")?.textContent, short: host.querySelector("summary small").textContent, unknown: host.querySelector(".unknown").textContent, doi: host.querySelector("a")?.getAttribute("href") };
  }, id);
  assert.deepEqual(await say(old), { cited: "Pliny, Tacitus, Someone ElseAugust 24, 79 · Book", short: "Pliny et al. · 79", unknown: "Unknown", doi: undefined });
  assert.equal((await say(encoded)).doi, "https://doi.org/10.1002/(SICI)1097%3C1::AID%3E3.0");
  await page.evaluate(async () => (await import("/core.js")).setLanguage("de"));
  assert.deepEqual(await say(old), { cited: "Pliny, Tacitus, Someone Else24. August 79 · Buch", short: "Pliny u. a. · 79", unknown: "unbekannt", doi: undefined });
});

test("on a phone nothing spills out and every way is there without a pointer", async (t) => {
  const { page, open, add, link, show, inProject, inSheet, dialog, sheet } = await desk(t, { phone: true }), long = "A remarkably long title that fits on no single line of any list and has to wrap or be cut";
  const source = await add("source", long, { bibliography: { type: "book", author: ["Tal, Eva"], publisher: "Forest Press" } }), note = await add("note", `Why? ${long}`);
  await add("task", long);
  await link(source, note);
  for (let k = 0; k < 2; k++) await add("note", long, { body: "The same." });
  const fits = async () => { await dialog.waitFor(); return page.evaluate(() => { const dialog = document.querySelector("#dialog"); return document.documentElement.scrollWidth <= innerWidth && dialog.scrollWidth <= dialog.clientWidth; }); };
  await open("dashboard");
  await show(source);
  await sheet.locator(".src-panel summary").click();
  await sheet.locator('[data-act="src-edit"]').click();
  assert.equal(await fits(), true, "details");
  await page.keyboard.press("Escape");
  await show(note);
  await inSheet("Links …");
  assert.equal(await fits(), true, "choosing");
  await page.keyboard.press("Escape");
  await sheet.locator('[data-act="close-editor"]').click();
  await inProject("Source overview…");
  assert.equal(await fits(), true, "overview");
  await page.keyboard.press("Escape");
  await inProject("Check for duplicates…");
  assert.equal(await fits(), true, "duplicates");
  // Two entries stand below each other.
  const [first, second] = await dialog.locator(".mg-pair").first().locator(".mg-name").all(), top = async (el) => (await el.boundingBox()).y;
  assert.ok(await top(second) > await top(first));
  await dialog.locator("[data-pair]").first().click();
  await dialog.locator(".mg-side.keep").waitFor();
  const [stays, goes] = await dialog.locator(".mg-side").all();
  assert.ok(await top(goes) > await top(stays));
  assert.equal(await fits(), true, "comparing");
});

test("K01: another save attempt does not overwrite a changed or newly touched bibliography field", async t => {
  const { page, open, add, show, change, entry, sheet, dialog, confirm, failed } = await desk(t);
  const id = await add("source", "Roots", { bibliography: { type: "book", publisher: "First" } });
  await open("dashboard");
  await show(id);
  await sheet.locator(".src-panel summary").click();
  await sheet.locator('[data-act="src-edit"]').click();
  const publisher = dialog.locator('[data-bib="publisher"]');
  await publisher.fill("My draft");
  await change(id, { bibliography: { publisher: "Another publisher", page: "123" } });
  await confirm.click();
  await failed.waitFor();
  await confirm.click();
  await page.waitForFunction(() => !document.querySelector("#dialog").open || document.querySelector("#dialog .error-box"));
  assert.equal((await entry(id)).bibliography.publisher, "Another publisher");
  assert.equal(await publisher.inputValue(), "My draft");
  await publisher.fill("First");
  await dialog.locator('[data-bib="page"]').fill("321");
  await confirm.click();
  await failed.waitFor();
  assert.equal((await entry(id)).bibliography.page, "123");
});
