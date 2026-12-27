// What a person needs when Astwerk runs on their own computer: the way here from an account of the online board, and a
// report they can pass on themselves because nobody else sees what fails.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { zipWrite } from "../../src/server/zip.mjs";
import { astwerk, until } from "./page.mjs";

const { version, support } = JSON.parse(fs.readFileSync("package.json", "utf8"));

/** The smallest account with a project, a note and a project in the trash, as the online board writes it. */
function accountZip() {
  const at = "2026-12-01T10:00:00.000Z", base = { created_at: at, updated_at: at };
  const project = (id, name, trashed_at = null) => ({ id, name, ...base, rev: 1, ai_access: "write", trashed_at, scratchpad: "", todos: '{"folders":[],"assignments":{}}', vision: "", archived_at: null, temp_rev: 0 });
  const rows = { projects: [project(1, "Beehives"), project(2, "Old plan", at)],
    items: [{ id: 1, project_id: 1, parent_id: null, kind: "note", title: "Slope", body: "Facing south", status: null, origin: "Astwerk", url: null, file: null, file_name: null, mime: null, review: 0, ...base, deleted: null, position: null, item_revision: 1, bibliography: null, certainty: null, successor_id: null, metadata: null }], links: [] };
  const counts = Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, list.length]));
  return zipWrite([...Object.entries(rows).map(([name, list]) => [`${name}.jsonl`, list.map((row) => `${JSON.stringify(row)}\n`).join("")]), ["manifest.json", JSON.stringify({ format: "astwerk-account", version: 1, counts })]]);
}

for (const [language, heading, kept, rest, done] of [
  ["en", "Import account data", "What stays in the ZIP file", ["Earlier versions", "Projects in the trash (1)"], "Imported project “Beehives”"],
  ["de", "Kontodaten importieren", "Was in der ZIP-Datei bleibt", ["Frühere Fassungen", "Projekte im Papierkorb (1)"], "Projekt „Beehives“ importiert"],
]) test(`the settings take over an account of the online board and name what stays behind (${language})`, async (t) => {
  const { page, call, base } = await astwerk(t, { language });
  await page.goto(`${base}/#/settings`);
  const section = page.locator("[data-section=export]");
  assert.doesNotMatch(await section.innerText(), /online/i);
  await page.locator("#import-vault").setInputFiles({ name: "Astwerk.zip", mimeType: "application/zip", buffer: accountZip() });
  const dialog = page.locator("#dialog[open]");
  await dialog.locator("h2", { hasText: heading }).waitFor();
  const left = dialog.locator("section", { hasText: kept });
  assert.deepEqual(await left.locator("li").allInnerTexts(), rest);
  assert.ok(await left.locator("li").first().isVisible(), "without a click");
  assert.equal(await dialog.locator("#import-exact").count(), 0, "there is only one way to read an account");
  assert.equal((await call("GET", "/api/projects")).length, 1, "nothing has been imported yet");
  await dialog.locator("[value=go]").click();
  await page.locator("#toast", { hasText: done }).waitFor();
  const projects = await call("GET", "/api/projects"), made = projects.find(({ name }) => name === "Beehives");
  assert.deepEqual([projects.length, made.aiAccess], [2, "none"]);
  assert.deepEqual((await call("GET", `/api/projects/${made.id}`)).items.map(({ title, created }) => [title, created]), [["Slope", "2026-12-01T10:00:00.000Z"]]);
});

test("a report names this version and what failed, but nothing from a project", async (t) => {
  const { page, open } = await astwerk(t, { quiet: /secret plan/ });
  await open("dashboard");
  // A defect of the page, once outside of any action and three times inside of one.
  await page.evaluate(async () => {
    setTimeout(() => { throw new RangeError('Invalid entry "secret plan" in /home/anna/private'); });
    const { guard, api } = await import("/core.js");
    for (let k = 0; k < 3; k++) await guard(() => JSON.parse('{"title": "secret plan", "text": secret}'))();
    // A refusal is no defect.
    await guard(() => api("GET", "/api/projects/999999"))();
    await new Promise((done) => setTimeout(done, 50));
  });
  await page.locator(".side-foot [data-act=help]").click();
  const dialog = page.locator("#dialog[open]");
  await dialog.locator("[data-act=report-problem]").click();
  await dialog.locator("h2", { hasText: "Report a problem" }).waitFor();
  const details = await dialog.locator("#problem-details").innerText(), lines = details.split("\n");
  assert.equal(lines[0], `Astwerk ${version}`);
  assert.match(details, /^(?:Linux|macOS|Windows) .+\nNode\.js \d+[^]*\nWindow 1440 × 900, en\n\nUnexpected errors since the start:\n/m);
  assert.match(details, /^\d\d:\d\d(?: [AP]M)?  RangeError\b/m);
  assert.match(details, /^\d\d:\d\d(?: [AP]M)?  SyntaxError\b.*  × 3$/m);
  assert.doesNotMatch(details, /secret|anna|private|title/);
  assert.equal(lines.filter((line) => /^\d\d:/.test(line)).length, 2, details);

  await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { globalThis.copied = text; }; });
  await dialog.locator("[data-act=copy-problem]").click();
  await until(() => page.evaluate(() => globalThis.copied), "copied");
  assert.equal(await page.evaluate(() => globalThis.copied), details);
  assert.match(await dialog.innerText(), /Astwerk sends nothing by itself/);
  assert.equal(await dialog.locator("a").getAttribute("href"), support);
});

for (const [contact, href, label] of [["beta@example.org", /^mailto:beta@example\.org\?subject=Astwerk%20/, "Write an email"], ["https://example.org/feedback", /^https:\/\/example\.org\/feedback$/, "Open the feedback page"], [null]])
  test(`a report leads to the contact of this release: ${contact ?? "none"}`, async (t) => {
    const { page, open } = await astwerk(t);
    await page.route("**/api/support", (route) => route.fulfill({ json: { system: ["Astwerk 9.9.9", "Linux"], problems: [{ at: "2026-12-27T10:00:00.000Z", text: "SqliteError: x", times: 1 }], contact } }));
    await open("dashboard");
    await page.locator(".side-foot [data-act=help]").click();
    await page.locator("#dialog [data-act=report-problem]").click();
    await page.locator("#problem-details").waitFor();
    const link = page.locator("#dialog .actions a"), text = await page.locator("#dialog").innerText();
    assert.match(text, /SqliteError: x/);
    assert.equal(/the person you got Astwerk from/.test(text), !contact);
    if (!contact) return assert.equal(await link.count(), 0, "a link that leads nowhere");
    assert.match(await link.getAttribute("href"), href);
    assert.equal(await link.innerText(), label);
  });
