import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { astwerk } from "./page.mjs";

async function setup(t, options) {
  const app = await astwerk(t, { context: { serviceWorkers: "block" }, ...options });
  const panel = app.page.locator("[data-section=assistant-checks]");
  return { ...app, panel, card: app.page.locator("[data-section=assistant]"), retry: panel.locator("[data-recheck]"),
    show: () => app.page.goto(app.base + "/#/integrations") };
}

test("a local recheck refreshes app cards without probing the client or losing an unsaved draft", async t => {
  const { app, page, show, panel, card, retry } = await setup(t, { language: "de" });
  const file = path.join(app.dir, "app-konfiguration/.cursor/mcp.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { astwerk: { command: "node", args: ["/other/start.mjs", "mcp", "--data", "/other/data"] } } }));
  const writes = [];
  page.on("request", r => { if (r.method() !== "GET" && /\/api\/(assistant|connect)/.test(r.url())) writes.push(r.url()); });
  await page.route("**/api/assistant", route => route.fulfill({ json: { enabled: false, mode: "chatbot", provider: "ollama", model: "test", models: ["test"], projects: [], analyses: [] } }));
  await show();
  await panel.getByText("Ein Hinweis").waitFor();
  await panel.getByText(/passt nicht zu diesem Astwerk/).waitFor();
  await panel.getByRole("button", { name: "Zu Cursor" }).click();
  const cursor = page.locator("[data-app-card=cursor]");
  assert.ok(await cursor.evaluate(el => el === document.activeElement));
  await card.locator("[name=enabled]").check();
  await card.locator("[name=mode]").selectOption("agent");
  await card.getByLabel("Garden").check();
  fs.writeFileSync(file, "broken");
  await retry.click();
  await panel.getByText(/Einstellungen von Cursor nicht lesen/).waitFor();
  assert.equal(await cursor.getAttribute("data-state"), "unlesbar");
  fs.writeFileSync(file, "{}");
  await retry.click();
  await panel.getByText(/kein Problem aufgefallen/).waitFor();
  assert.equal(await cursor.getAttribute("data-state"), "fehlt");
  assert.equal(await panel.locator("[data-count]").innerText(), "");
  await page.route("**/api/connect", route => route.fulfill({ status: 500, json: { error: "Private details" } }));
  await retry.click();
  await panel.getByText(/letzten bekannten Stand/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /kein Problem aufgefallen|Private details/);
  assert.equal(await cursor.getAttribute("data-state"), "fehlt");
  assert.ok(await card.getByLabel("Garden").isChecked());
  assert.equal(await card.locator("[name=mode]").inputValue(), "agent");
  assert.deepEqual(writes, []);
});

test("on a phone the local report filters unavailable projects and links to the technical activity log", async t => {
  const { page, show, call, project, panel, retry } = await setup(t, { phone: true });
  const { id } = await call("POST", "/api/projects", { name: "Garden <img src=x>" });
  const { project: { rev } } = await call("GET", `/api/projects/${project}`);
  await call("PATCH", `/api/projects/${project}`, { expected_revision: rev, aiAccess: "none" });
  let attempt = 0;
  const issues = [
    { code: "unknown-view", skill: "astwerk-history", tool: "project_context", view: "old_view" },
    { code: "unknown-skill", skill: "astwerk", reference: "astwerk-timeline" },
    { code: "tool-conflicts", tool: "update_item", project: id, count: 3 },
    { code: "tool-errors", tool: "inspect_project", project: id, count: 5 },
    { code: "tool-input", tool: "add_items", project: id, count: 4 },
    { code: "tool-errors", tool: "hidden_operation", project, count: 5 },
    { code: "tool-errors", tool: "removed_operation", project: 999, count: 5 },
  ];
  await page.route("**/api/assistant/checks", route => {
    if (++attempt === 2) return route.fulfill({ status: 500, json: { error: "Private details" } });
    return route.fulfill({ json: { issues: attempt === 1 ? [] : issues } });
  });
  await show();
  await panel.locator(".check-results:not([aria-busy])").waitFor({ state: "attached" });
  assert.equal(await panel.locator("details").evaluate(el => el.open), false);
  await panel.locator("summary").click();
  await panel.getByText("No issues found in this check.").waitFor();
  await retry.click();
  await panel.getByText("The local check could not run.").waitFor();
  assert.doesNotMatch(await panel.innerText(), /Private details|No issues/);
  await retry.click();
  await panel.getByText("5 findings").waitFor();
  const report = await panel.innerText();
  assert.match(report, /astwerk-timeline/);
  assert.match(report, /old_view.*project_context/);
  assert.match(report, /last 3 calls.*update_item.*Garden <img src=x>.*conflicts/);
  assert.match(report, /last 5 calls.*inspect_project.*server errors/);
  assert.match(report, /last 4 requests.*add_items/);
  assert.doesNotMatch(report, /hidden_operation|removed_operation/);
  assert.equal(await panel.locator("img").count(), 0);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  await panel.getByRole("link", { name: "Project configuration" }).first().click();
  await page.locator("#cc-log").waitFor();
  assert.equal(new URL(page.url()).hash, `#/p/${id}/control/rules`);
});

test("saving a revocation discards a pending report even if the earlier response arrives last", async t => {
  const { page, project, show, card, panel } = await setup(t);
  const draft = { enabled: true, mode: "chatbot", provider: "ollama", model: "test", models: ["test"], read: true, projects: [project], analyses: [] };
  await page.route("**/api/assistant", route => route.fulfill({ json: route.request().method() === "GET" ? draft : { ...draft, enabled: false, read: false, projects: [] } }));
  const checks = "**/api/assistant/checks", held = Promise.withResolvers();
  await page.route(checks, route => route.fulfill({ json: { issues: [] } }));
  await page.route(checks, route => held.resolve(route), { times: 1 });
  await show();
  const previous = await held.promise;
  await card.locator("[name=enabled]").uncheck();
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await panel.locator(".check-results:not([aria-busy])").waitFor({ state: "attached" });
  await panel.locator("summary").click();
  await panel.getByText("No issues found in this check.").waitFor();
  const late = page.waitForResponse(checks);
  await previous.fulfill({ json: { issues: [{ code: "tool-conflicts", project, tool: "old_tool", count: 3 }] } });
  await (await late).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.doesNotMatch(await panel.innerText(), /old_tool|Garden/);
  assert.match(await panel.innerText(), /No issues/);
});
