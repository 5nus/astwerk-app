// "Your AI": connecting the apps of this computer, what they may see, and taking it back. A folder stands in for the
// settings of the real apps, and this test plays the app: it starts what Astwerk handed over.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { zipEntries, zipRead } from "../../src/server/zip.mjs";
import { astwerk, until } from "./page.mjs";

/** `apps`: folders by which the apps are found, `files`: their settings. */
async function connections(t, { apps = [], files = {}, ...options } = {}) {
  const own = await astwerk(t, options), { app, page, base } = own, home = path.join(app.dir, "app-konfiguration");
  for (const folder of apps) fs.mkdirSync(path.join(home, folder), { recursive: true });
  for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true }); fs.writeFileSync(path.join(home, file), text); }
  const card = (id) => page.locator(`[data-app-card="${id}"]`), dialog = page.locator("#dialog"), toast = (text) => page.locator("#toast", { hasText: text }).waitFor();
  const show = async () => { await page.goto(`${base}/#/integrations`); await page.locator("[data-section=direct]").waitFor(); };
  return { ...own, home, card, dialog, toast, show, label: (id) => card(id).locator(".app-state").innerText(), confirm: () => dialog.locator("[value=go]").click() };
}
/** Installs Claude's extension and starts it like Claude does; answers with a way to call its tools. */
async function claude(t, app) {
  const bytes = fs.readFileSync(path.join(app.dir, "verbindungen", "Astwerk.mcpb")), entries = zipEntries(bytes), folder = path.join(app.dir, "installiert");
  for (const name of entries.keys()) { fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true }); fs.writeFileSync(path.join(folder, name), zipRead(bytes, entries, name)); }
  const { server: { mcp_config: { args, env } } } = JSON.parse(fs.readFileSync(path.join(folder, "manifest.json"), "utf8")), client = new Client({ name: "claude-ai", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: args.map((arg) => arg.replaceAll("${__dirname}", folder)), env: { ...process.env, ...env }, stderr: "ignore" }));
  t.after(() => client.close());
  return async (name, input = {}) => { const { content, isError } = await client.callTool({ name, arguments: input }); if (isError) throw new Error(content[0].text); return JSON.parse(content[0].text); };
}

// A program stands in for each outside app. Count only real clicks inside
// Astwerk. Installation, login, approvals and restarts outside it are unmeasured.
for (const id of ["chatgpt", "claude-desktop"]) test(`${id} from the project to a successful test, with a simulated host`, async t => {
  const { page, open, app, home, card, dialog } = await connections(t, { apps: [id === "chatgpt" ? ".codex" : ".config/Claude"] });
  await open("dashboard");
  await page.locator(".dash").waitFor();
  await page.evaluate(() => {
    window.clicks = 0;
    document.addEventListener("click", e => { if (e.isTrusted) window.clicks++; }, true);
  });
  const start = performance.now(), panel = card(id);
  await page.locator('#side [data-page="integrations"]').click();
  await panel.locator("[data-act=connect-app]").click();
  await dialog.locator("[name=g-project]").check();
  await dialog.locator('[value="go"]').click();
  await panel.and(page.locator("[data-state=wartet]")).waitFor();
  if (id === "chatgpt") {
    const config = JSON.parse(fs.readFileSync(path.join(home, ".codex/plugins/astwerk/.mcp.json"), "utf8")).mcpServers.astwerk;
    const client = new Client({ name: "codex-mcp-client", version: "1" });
    await client.connect(new StdioClientTransport({ ...config, env: { ...process.env, ...config.env }, stderr: "ignore" }));
    t.after(() => client.close());
    const reply = await client.callTool({ name: "list_projects", arguments: {} });
    assert.ok(!reply.isError && JSON.parse(reply.content[0].text).some(project => project.name === "Garden"));
  } else {
    const ask = await claude(t, app);
    assert.ok((await ask("list_projects")).some(project => project.name === "Garden"));
  }
  await panel.locator(".test-result.ok", { hasText: "tools" }).waitFor();
  await panel.locator(".skill-status", { hasText: "astwerk-writing" }).waitFor();
  const elapsed = Math.round(performance.now() - start), clicks = await page.evaluate(() => window.clicks);
  t.diagnostic(`${id} · Astwerk only · ${clicks} clicks · ${elapsed} ms · external app simulated`);
  assert.equal(clicks, 4);
});

test("R09: manual entries without --app warn about access even alongside a narrow grant", async t => {
  const { home, call, show, card, page, dialog, project } = await connections(t, { language: "de" });
  await call("POST", "/api/connect/app", { app: "cursor", access: { write: false, projects: [project] } });
  const file = path.join(home, ".cursor/mcp.json"), config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.mcpServers.astwerk.args.splice(-2);
  fs.writeFileSync(file, JSON.stringify(config));
  await show();
  assert.equal(await card("cursor").getAttribute("data-state"), "ohne-auswahl");
  assert.match(await card("cursor").innerText(), /jedes Projekt lesen und ändern/);
  assert.equal(await card("cursor").locator("[data-act=test-app]").count(), 0);
  assert.match(await page.locator('[data-grant="cursor"]').innerText(), /manuelle Eintrag bleibt/i);
  await page.locator('[data-act=revoke-grant][data-app="cursor"]').click();
  assert.match(await dialog.innerText(), /manuelle Eintrag bleibt/i);
  assert.doesNotMatch(await dialog.innerText(), /verliert sofort/);
  await dialog.locator('[value="go"]').click();
  await page.locator('[data-act=revoke-grant][data-app="cursor"]').waitFor({ state: "detached" });
  assert.equal(await card("cursor").getAttribute("data-state"), "ohne-auswahl");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), config);
});

test("R08/R09: the board explains that a customized entry survives withdrawal", async t => {
  const { home, call, show, card, page, dialog, project, confirm } = await connections(t, { language: "de" });
  await call("POST", "/api/connect/app", { app: "cursor", access: { write: false, projects: [project] } });
  const file = path.join(home, ".cursor/mcp.json"), config = JSON.parse(fs.readFileSync(file, "utf8"));
  config.mcpServers.astwerk.disabled = true;
  fs.writeFileSync(file, JSON.stringify(config));
  await show();
  assert.match(await card("cursor").innerText(), /Einstellungen/);
  assert.equal(await card("cursor").locator("[data-act=test-app]").count(), 0);
  await page.locator('[data-act=revoke-grant][data-app="cursor"]').click();
  assert.match(await dialog.innerText(), /Eintrag bleibt/);
  assert.doesNotMatch(await dialog.innerText(), /entfernt auch seinen Eintrag/);
  await confirm();
  await page.locator('[data-act=revoke-grant][data-app="cursor"]').waitFor({ state: "detached" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), config);
});

test("project access keeps every name, count and permission together even on a narrow phone", async t => {
  const { call, page, show, project } = await connections(t, { language: "de", phone: true });
  await call("POST", "/api/projects", { name: "Feldtagebuch" + "Sommer".repeat(18) });
  await show();
  const rows = page.locator("[data-section=access] .access-row");
  assert.equal(await rows.count(), 2);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const row of await rows.all()) {
      const { name, count, group, inside } = await row.evaluate(el => {
        const rect = selector => el.querySelector(selector).getBoundingClientRect();
        const { left, right } = el.getBoundingClientRect();
        return { name: rect("b"), count: rect("small"), group: rect("[role=radiogroup]"),
          inside: [...el.querySelectorAll("b, small, button")].every(child => {
            const box = child.getBoundingClientRect();
            return box.left >= left - 1 && box.right <= right + 1 && child.scrollWidth <= child.clientWidth + 1;
          }) };
      });
      assert.ok(name.bottom <= count.top, "entry count below the title");
      assert.ok(inside, "no clipped name or control at " + width);
      if (width === 1440 && await row.locator("b").innerText() === "Garden") assert.ok(group.left > name.right);
      else if (width === 320) assert.ok(group.top >= count.bottom);
    }
  }
  const read = page.locator(`[data-act=set-access][data-id="${project}"][data-access=read]`);
  await read.tap();
  await until(async () => await read.getAttribute("aria-checked") === "true");
});

test("Claude: choose, connect, use, narrow and disconnect", async (t) => {
  const { app, page, call, project, card, dialog, toast, show, label, confirm } = await connections(t, { apps: [".config/Claude"] });
  const house = (await call("POST", "/api/projects", { name: "House" })).id, diary = (await call("POST", "/api/projects", { name: "Diary" })).id;
  await show();
  assert.equal(await label("claude-desktop"), "Not connected");
  assert.match(await page.locator("[data-section=grants]").innerText(), /No connection allowed yet/);

  // What is blocked for all apps shows in the choice, and in what never goes out.
  await page.locator(`[data-act=set-access][data-id="${diary}"][data-access=none]`).click();
  await toast("AI access to “Diary”: Blocked");
  assert.match(await page.locator("[data-section=flow]").innerText(), /Never goes out\s+Blocked projects \(Diary\)/);
  await card("claude-desktop").locator("[data-act=connect-app]").click();
  const means = () => dialog.locator(".grant-meaning").innerText();
  assert.ok(await dialog.locator("[value=go]").isDisabled());
  await dialog.locator('[name=g-write][value="1"]').check();
  await dialog.locator("[name=g-scope][value=all]").check();
  assert.match(await means(), /Reads and adds to\s+(House, Garden|Garden, House) and every project you create later\s+Never sees\s+Diary\s+Goes to Anthropic\s+What Claude looks up/);
  // A ticked project says by itself that not all are meant; none at all cannot be confirmed.
  await dialog.locator(`[name=g-project][value="${house}"]`).check();
  assert.ok(await dialog.locator("[name=g-scope][value=some]").isChecked());
  await dialog.locator('[name=g-write][value=""]').check();
  assert.match(await means(), /Only reads\s+House\s+Never sees\s+(Garden, Diary|Diary, Garden)/);
  await dialog.locator(`[name=g-project][value="${house}"]`).uncheck();
  assert.match(await means(), /Choose at least one project/);
  assert.ok(await dialog.locator("[value=go]").isDisabled());
  await dialog.locator(`[name=g-project][value="${house}"]`).check();
  await dialog.locator('[name=g-write][value="1"]').check();
  await confirm();

  // Nothing opens in a test, so the page says how it goes by hand. It notices by itself that Claude has started Astwerk.
  await card("claude-desktop").and(page.locator("[data-state=wartet]")).waitFor();
  assert.match(await card("claude-desktop").innerText(), /Waiting for Claude\s+Next step: In Claude Desktop, open Settings[^]*Astwerk\.mcpb/);
  const ask = await claude(t, app);
  await toast("Claude is connected");
  assert.match(await card("claude-desktop").innerText(), /Connected\s+Next step: Start a new chat in Claude/);
  assert.deepEqual((await ask("list_projects")).map(({ name }) => name), ["House"]);
  await page.reload();
  await card("claude-desktop").locator(".app-detail", { hasText: "Last used just now" }).waitFor();
  const row = page.locator('[data-grant="claude-desktop"]');
  assert.match(await row.innerText(), /Read and add · House\s+Allowed just now · last used just now · goes to Anthropic/);
  assert.equal(await page.locator("[data-section=other]").count(), 0, "an app with a card is no other app");
  assert.equal((await row.locator(".ar-name").innerText()).split("\n").length, 3, "app, access and latest use on separate lines");
  await card("claude-desktop").locator("[data-act=test-app]").click();
  await card("claude-desktop").locator(".test-result.ok", { hasText: "tools" }).waitFor();

  await row.locator("[data-act=edit-grant]").click();
  assert.ok(await dialog.locator(`[name=g-project][value="${house}"]`).isChecked(), "the dialog starts with what is allowed");
  await dialog.locator("[name=g-scope][value=all]").check();
  await dialog.locator('[name=g-write][value=""]').check();
  await dialog.locator("[name=g-history]").check();
  await confirm();
  await toast("Access for Claude Desktop changed");
  assert.match(await row.innerText(), /Read only · with history · all projects/);
  assert.deepEqual((await ask("list_projects")).map(({ id }) => id).sort(), [project, house].sort());

  await row.locator("[data-act=revoke-grant]").click();
  assert.match(await dialog.innerText(), /loses access to Astwerk immediately[^]*can no longer read or save anything/);
  await dialog.locator("[value=cancel]").click();
  assert.equal(await row.count(), 1);
  await row.locator("[data-act=revoke-grant]").click();
  await confirm();
  await toast("Claude Desktop is disconnected");
  assert.equal(await label("claude-desktop"), "Not connected");
  await assert.rejects(ask("list_projects"), /getrennt/);
});

test("Claude without the extension stays without it: another Astwerk and a new permission change the entry", async (t) => {
  const { app, home, page, project, call, card, dialog, show, confirm } = await connections(t, { apps: [".config/Claude"] }), panel = card("claude-desktop");
  const file = path.join(home, ".config/Claude/claude_desktop_config.json"), config = () => JSON.parse(fs.readFileSync(file, "utf8"));
  await call("POST", "/api/connect/app", { app: "claude-desktop", access: { write: false, projects: [project] }, way: "entry" });
  const written = config();
  // The same data with another copy of Astwerk, which is still there.
  const other = path.join(home, "Astwerk.AppImage");
  fs.writeFileSync(other, "");
  for (const permitted of [true, false]) {
    if (!permitted) await call("DELETE", "/api/connect/grants/claude-desktop"); // the entry then belongs to somebody else's permission
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { astwerk: { ...written.mcpServers.astwerk, command: other } } }));
    await show();
    await panel.and(page.locator("[data-state=anderer-stand]")).waitFor();
    await panel.getByRole("button", { name: "Point to this Astwerk" }).click();
    assert.match(await dialog.innerText(), /Next step: Quit Claude completely and open it again\./, "no word of an extension");
    if (!permitted) await dialog.locator("[name=g-project]").check();
    await confirm();
    await panel.and(page.locator("[data-state=wartet]")).waitFor();
    assert.deepEqual(config(), written);
  }
  assert.match(await panel.innerText(), /Waiting for Claude\s+Next step: Quit Claude completely and open it again\./);
  assert.ok(!fs.existsSync(path.join(app.dir, "verbindungen", "Astwerk.mcpb")));
});

test("ChatGPT, and an app that is not there yet", async (t) => {
  const { home, page, card, show, label, confirm } = await connections(t, { apps: [".codex"], language: "de" });
  await show();
  assert.equal(await label("claude-desktop"), "Auf diesem Rechner nicht gefunden");
  assert.equal(await card("claude-desktop").locator("a.btn").getAttribute("href"), "https://claude.com/download");
  await card("chatgpt").locator("[data-act=connect-app]").click();
  assert.equal(await label("chatgpt"), "Auf diesem Rechner nicht gefunden");
  assert.match(await page.locator("#dialog").innerText(), /Geht an OpenAI[^]*Desktop-App[^]*Nächster Schritt: Gehe in ChatGPT Desktop zu Plugins/);
  await page.locator("#dialog [name=g-project]").check();
  await confirm();
  await card("chatgpt").and(page.locator("[data-state=wartet]")).waitFor();
  assert.ok(fs.existsSync(path.join(home, ".codex/plugins/astwerk/.mcp.json")));
  await card("chatgpt").locator("[data-act=cancel-app]").click();
  await card("chatgpt").and(page.locator("[data-state=fehlt]")).waitFor();
  assert.ok(!fs.existsSync(path.join(home, ".codex/plugins/astwerk")), "nothing stays behind");
});

test("ChatGPT can refresh an installed AppImage plugin without another permission or a premature success", async t => {
  const { page, call, card, project, show, label } = await connections(t, { apps: [".codex"], language: "de" });
  await call("POST", "/api/connect/app", { app: "chatgpt", access: { write: false, projects: [project] } });
  const asked = [];
  let preparing = true;
  await page.route("**/api/connect", async route => {
    const response = await route.fetch(), state = await response.json();
    Object.assign(state.apps.find(each => each.id === "chatgpt"), preparing ? { installed: true, preparing: true, state: "anderer-stand" }
      : { installed: true, pluginCopy: asked.length ? "current" : "stale", canRefresh: !asked.length });
    await route.fulfill({ response, json: state });
  });
  await page.route("**/api/connect/app", async route => {
    asked.push(route.request().postDataJSON());
    await route.fulfill({ json: { app: "chatgpt", refreshed: true } });
  });
  await show();
  const panel = card("chatgpt");
  assert.match(await label("chatgpt"), /wird vorbereitet/);
  assert.equal(await panel.locator("button").count(), 0);
  preparing = false;
  await panel.getByText(/ältere Kopie/).waitFor();
  assert.match(await label("chatgpt"), /ältere Kopie/);
  assert.match(await panel.innerText(), /Plugins → Persönlich/);
  await panel.getByRole("button", { name: "Plugin aktualisieren" }).click();
  await panel.getByText(/Das lokale Plugin ist aktuell/).waitFor();
  assert.deepEqual(asked, [{ app: "chatgpt", way: "refresh" }]);
  assert.match(await label("chatgpt"), /Wartet/);
  assert.match(await panel.innerText(), /neuen lokalen Chat/);
  assert.equal(await panel.locator("[data-again], [data-way], .test-result.ok").count(), 0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("ChatGPT works through the entry of Codex: its card says whose access counts, and what ends it", async t => {
  const { page, call, card, dialog, project, show } = await connections(t, { apps: [".codex"], context: { serviceWorkers: "block" } });
  await call("POST", "/api/connect/app", { app: "chatgpt", access: { write: false, projects: [project] } });
  // No test starts the real apps. The page is told what the server says where both are there and Codex has its entry.
  await page.route("**/api/connect", async (route) => {
    const response = await route.fetch(), state = await response.json(), app = (id) => state.apps.find((each) => each.id === id);
    Object.assign(app("codex"), { installed: true, canWrite: true, entry: true, state: "verbunden" });
    Object.assign(app("chatgpt"), { installed: true, through: "codex", state: "verbunden" });
    state.grants.push({ ...state.grants[0], app: "codex", name: "Codex", write: true, projects: null });
    return route.fulfill({ response, json: state });
  });
  await show();
  const shared = /ChatGPT Desktop uses the connection of Codex\. What you allow Codex applies to both\./;
  assert.match(await card("chatgpt").innerText(), new RegExp(`Uses Codex access\\s+${shared.source}\\s+Read and add · Garden\\s+Next step: Start a new local chat in ChatGPT Desktop`));
  assert.deepEqual(await card("chatgpt").locator("button").evaluateAll((all) => all.map(({ dataset: { act, app } }) => [act, app])), [["test-app", "codex"], ["edit-grant", "codex"]], "a plugin of its own would change nothing");
  for (const id of ["chatgpt", "codex"]) assert.match(await page.locator(`[data-grant="${id}"]`).innerText(), shared);
  await card("chatgpt").locator('[data-act=edit-grant][data-app="codex"]').click();
  assert.match(await dialog.innerText(), shared);
  await dialog.locator("[value=cancel]").first().click();
  await page.locator('[data-act=revoke-grant][data-app="chatgpt"]').click();
  assert.match(await dialog.innerText(), /still works through the connection of Codex\. Disconnect Codex as well to end its access\./);
  assert.doesNotMatch(await dialog.innerText(), /loses access/);
  await dialog.locator("[value=cancel]").first().click();
  const revision = async () => ({ expected_revision: (await call("GET", `/api/projects/${project}/rev`)).rev });
  await call("PATCH", `/api/projects/${project}`, { ...await revision(), aiAccess: "none" });
  await page.reload();
  await card("chatgpt").getByText(/No projects are currently visible/).waitFor();
  assert.doesNotMatch(await card("chatgpt").innerText(), /Garden/);
  await call("PATCH", `/api/projects/${project}`, { ...await revision(), aiAccess: "write" });
  await call("POST", `/api/projects/${project}/archive`, await revision());
  await page.reload();
  await card("chatgpt").getByText(/Read only · Garden/).waitFor();
  assert.doesNotMatch(await card("chatgpt").innerText(), /Read and add/);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("the first steps do not offer ChatGPT while something in the settings of Codex goes before it", async t => {
  const { page, base } = await connections(t, { apps: [".codex", ".config/Claude"], start: true });
  await page.route("**/api/connect", async (route) => {
    const response = await route.fetch(), state = await response.json(), app = (id) => state.apps.find((each) => each.id === id);
    Object.assign(app("codex"), { installed: true, canWrite: true, entry: true, state: "anderer-stand" });
    Object.assign(app("chatgpt"), { installed: true, through: "codex", state: "anderer-stand" });
    app("claude-desktop").installed = true;
    return route.fulfill({ response, json: state });
  });
  await page.goto(base);
  const offered = page.locator("#start [data-act=connect-app]");
  await offered.first().waitFor();
  assert.deepEqual(await offered.allInnerTexts(), ["Claude Desktop"]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("ChatGPT that starts another Astwerk: one click brings it here, an entry changed by hand gets no button", async t => {
  const file = ".codex/plugins/astwerk/.mcp.json", theirs = { mcpServers: { astwerk: { command: "/elsewhere/Astwerk.AppImage", args: ["/elsewhere/data/verbindungen/start.mjs", "--no-sandbox", "mcp", "--data", "/elsewhere/data", "--app", "chatgpt"], env: { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" } } } };
  const { home, page, card, dialog, show, label, confirm } = await connections(t, { apps: [".codex"], files: { [file]: JSON.stringify(theirs) } });
  const config = () => JSON.parse(fs.readFileSync(path.join(home, file), "utf8")), panel = card("chatgpt");
  await show();
  assert.equal(await label("chatgpt"), "Different configuration");
  assert.match(await panel.innerText(), /“Point to this Astwerk” replaces the entry\. The previous file is backed up first\./);
  await panel.getByRole("button", { name: "Point to this Astwerk" }).click();
  assert.match(await dialog.innerText(), /The existing Astwerk entry and its settings will be replaced after a backup\./);
  await dialog.locator("[name=g-project]").check();
  await confirm();
  await panel.and(page.locator("[data-state=wartet]")).waitFor();
  assert.notEqual(config().mcpServers.astwerk.command, theirs.mcpServers.astwerk.command);
  const lists = path.join(home, ".agents/plugins"), copy = fs.readdirSync(lists).find(name => name.startsWith("astwerk.mcp.json.vor-astwerk-"));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(lists, copy), "utf8")), theirs);

  await panel.locator("[data-act=cancel-app]").click();
  await panel.and(page.locator("[data-state=fehlt]")).waitFor();
  assert.ok(!fs.existsSync(path.join(home, ".codex/plugins/astwerk")), "nothing stays behind");
  theirs.mcpServers.astwerk.args.push("--mine");
  fs.mkdirSync(path.join(home, ".codex/plugins/astwerk"));
  fs.writeFileSync(path.join(home, file), JSON.stringify(theirs));
  await page.reload();
  await panel.and(page.locator("[data-state=unlesbar]")).waitFor();
  assert.match(await panel.innerText(), /Configuration not readable[^]*has an unknown structure\. Astwerk therefore does not change the file\.[^]*Fix the file or add Astwerk manually/);
  assert.equal(await panel.locator("button").count(), 0);
  assert.deepEqual(config(), theirs);
});

test("both setups pending after restart: web chat links and pasting still work without changing access", async t => {
  const { call, page, show, card, context, items, project } = await connections(t, { apps: [".codex"], language: "de" });
  for (const app of ["chatgpt", "claude-desktop"]) await call("POST", "/api/connect/app", { app, access: { write: false, projects: [project] } });
  const before = (await call("GET", "/api/connect")).grants;
  const target = await call("POST", "/api/projects", { name: "Sommer" });
  await show();
  await page.reload();
  await card("chatgpt").getByText("Vorbereitet · Desktop-App nicht erkannt").waitFor();
  assert.match(await card("chatgpt").innerText(), /Plugins → Persönlich/);
  assert.match(await card("claude-desktop").innerText(), /Erweiterungen → Verwalten[^]*Astwerk\.mcpb/);
  assert.equal(await page.locator("[data-again]").count(), 0);
  const web = page.locator("[data-section=browser]"), opened = [];
  assert.equal(await page.locator(".set-index button").first().getAttribute("data-key"), "direct");
  assert.equal(await page.locator(".set-card[data-section]").first().getAttribute("data-section"), "direct");
  assert.ok(!await web.locator(".chat-steps").isVisible());
  assert.ok(await web.locator("[data-act=browser-paste]").isVisible());
  await page.locator(".set-index [data-key=browser]").click();
  await web.locator(".chat-steps").waitFor();
  await context.route(/^https:\/\//, route => {
    opened.push([route.request().url(), route.request().headers().referer]);
    return route.fulfill({ contentType: "text/html", body: "<p>Example chat</p>" });
  });
  for (const a of await web.locator("a").all()) {
    const [chat] = await Promise.all([context.waitForEvent("page"), a.click()]);
    await chat.waitForLoadState();
    assert.ok(await chat.evaluate(() => !window.opener));
    await chat.close();
  }
  assert.deepEqual(opened, [["https://chatgpt.com/", undefined], ["https://claude.ai/new", undefined]]);
  await page.locator("#chat-project").selectOption(String(target.id));
  await web.locator("[data-act=browser-paste]").click();
  await page.locator("#dialog h2", { hasText: "Sommer" }).waitFor();
  await page.locator("#cap-text").fill("## Sommerfest\n\nWir planen eine kurze Wanderung.");
  await page.locator("#cap-preview li").first().waitFor();
  assert.deepEqual(await items(target.id), [], "preview only");
  await page.locator("#cap-go").click();
  await until(async () => (await items(target.id)).some(i => i.title === "Sommerfest"));
  assert.deepEqual((await call("GET", "/api/connect")).grants, before);
  await show();
  for (const app of ["claude-desktop", "chatgpt"]) {
    await card(app).locator("[data-act=cancel-app]").click();
    await card(app).and(page.locator("[data-state=fehlt]")).waitFor();
  }
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
});

test("who chooses an app on this computer at the start lands at these apps, not at the web chats [B165]", async t => {
  const { base, card, page } = await connections(t, { start: true, apps: [".cursor"] });
  await page.goto(base);
  await page.getByRole("button", { name: "Choose an app on this computer" }).click();
  await until(async () => (await page.evaluate(() => document.activeElement.innerText)) === "Terminal and editors");
  const top = await page.locator("[data-section=local] h2").evaluate((el) => el.getBoundingClientRect().top);
  assert.ok(top >= 0 && top < 200, `the apps begin ${Math.round(top)} px below the upper edge`);
  assert.ok(await card("cursor").locator("[data-act=connect-app]").isVisible());
});

test("web chat on a phone: first answer starts a project without an installation or grant", async t => {
  const { call, page, show } = await connections(t, { start: true, phone: true, language: "de" });
  await show();
  await page.locator("[data-act=browser-paste]").tap();
  await page.locator("#start-text").fill("# Fahrradtour\n\n## Anfahrt\n\nWir nehmen den Zug.");
  await page.locator("#start-name").waitFor();
  await page.locator("#start form [type=submit]").tap();
  await page.locator("#start [data-step=done]").waitFor();
  assert.deepEqual((await call("GET", "/api/projects")).map(p => p.name), ["Fahrradtour"]);
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
});

test("a web prompt includes only the selected entry and works without granting an AI access", async t => {
  const { call, context, page, project, show, items } = await connections(t);
  await context.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.promptCopy = text; } } }));
  const entry = text => call("POST", `/api/projects/${project}/items`, { title: text, kind: "note", parent: null, body: text });
  const first = await entry("Water the roses");
  await entry("Private diary");
  await show();
  await page.locator("[data-act=browser-prompt]").click();
  await page.locator('[data-via="chat"][aria-pressed=true]').waitFor();
  assert.equal(await page.locator("[data-entry]:checked").count(), 0);
  await page.locator(`[data-entry="${first.id}"]`).check();
  await page.locator("[data-act=compose-copy]").click();
  await until(async () => await page.evaluate(() => !!window.promptCopy));
  const prompt = await page.evaluate(() => window.promptCopy);
  assert.match(prompt, /Water the roses/);
  assert.doesNotMatch(prompt, /Private diary|get_item|add_items/);
  await page.locator("#cp-answer").fill("# Rose care\n\nWater in the morning.");
  await page.locator("[data-act=compose-answer]").click();
  await until(async () => (await items()).some(i => i.title === "Rose care" && i.review));
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
  await show();
  await page.locator(`[data-act=set-access][data-id="${project}"][data-access=none]`).click();
  await page.locator("[data-act=browser-prompt]").waitFor({ state: "detached" });
});

test("other apps: every state says what to do next", async (t) => {
  const elsewhere = JSON.stringify({ mcpServers: { astwerk: { command: "node", args: ["/elsewhere/bin/astwerk.mjs", "mcp", "--data", "/elsewhere/data"] }, mine: { command: "x" } } });
  const { home, page, card, dialog, toast, show, label, confirm } = await connections(t, { apps: [".lmstudio", ".gemini"], files: { ".cursor/mcp.json": elsewhere, ".codeium/windsurf/mcp_config.json": "{ // mine\n}" } });
  await show();
  assert.equal(await label("cursor"), "Different configuration");
  assert.equal(await label("windsurf"), "Configuration not readable");
  assert.equal(await card("windsurf").locator("button").count(), 0, "nothing to press that cannot work");
  assert.equal(await label("lmstudio"), "Not set up");
  // An editor is recognised by the settings folder it creates itself: installed alone is not enough [B164].
  assert.match(await page.locator("[data-section=local]").innerText(), /Not found: .*VS Code.*They appear here once you have installed and opened them\./);
  await card("cursor").locator("[data-act=connect-app]").click();
  assert.match(await dialog.innerText(), /Goes to the provider of the model you use in Cursor[^]*will be replaced/);
  await page.locator("#dialog [name=g-project]").check();
  await confirm();
  await toast("Cursor is set up. Restart Cursor");
  assert.equal(await label("cursor"), "Set up, not used yet");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home, ".cursor/mcp.json"), "utf8")).mcpServers).sort(), ["astwerk", "mine"]);

  // A broken entry: the test says why and offers to write it again.
  await card("lmstudio").locator("[data-act=connect-app]").click();
  await page.locator("#dialog [name=g-project]").check();
  await confirm();
  await toast("LM Studio is set up");
  const file = path.join(home, ".lmstudio/mcp.json"), written = JSON.parse(fs.readFileSync(file, "utf8"));
  await page.route("**/api/connect/test", (route) => route.fulfill({ json: { ok: false, app: "lmstudio", error: "spawn ENOENT" } }));
  await card("lmstudio").locator("[data-act=test-app]").click();
  assert.match(await card("lmstudio").locator(".test-result.warn").innerText(), /Astwerk does not start: spawn ENOENT\s+Next step/);
  await page.unroute("**/api/connect/test");
  await card("lmstudio").locator(".test-result [data-act=connect-app]").click();
  await confirm();
  await card("lmstudio").locator(".test-result").waitFor({ state: "detached" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), written);
});

test("loading, failing and trying again", async (t) => {
  const { page, base, open } = await connections(t);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await open("dashboard");
  await page.route("**/api/connect", async (route) => { await held; await route.fulfill({ status: 500, json: { error: "Datenbank gesperrt" } }); });
  await page.goto(`${base}/#/integrations`);
  await page.locator("[aria-busy=true]", { hasText: "Loading connections" }).waitFor();
  release();
  await page.locator("[role=alert]", { hasText: "Connections unavailable" }).waitFor();
  assert.ok(await page.locator("[data-section=access] .access-row").count(), "access per project works without it");
  await page.unroute("**/api/connect");
  await page.locator("[data-act=reload-integrations]").click();
  await page.locator("[data-section=direct]").waitFor();
});

test("the first steps connect without a choice of projects, wait for Claude and go on when it is there", async (t) => {
  const { app, page, base, call, dialog, confirm } = await connections(t, { apps: [".config/Claude"], start: true });
  const sheet = page.locator("#start"), step = (name) => sheet.locator(`[data-step=${name}]`).waitFor();
  await page.goto(base);
  await step("ai");
  await sheet.locator("[data-act=connect-app]", { hasText: "Claude" }).click();
  await dialog.locator(".facts").waitFor();
  // There is no project to pick yet, and only an app that may add can begin the first one.
  assert.match(await dialog.innerText(), /Reads and adds to\s+Every project you create later[^]*Goes to Anthropic[^]*Access: All projects, read and write · Change access/);
  assert.equal(await dialog.locator("[role=alert], [name=g-scope][value=some]").count(), 0);
  await confirm();
  await step("wait");
  assert.deepEqual((await call("GET", "/api/connect")).grants.map(({ write, history, projects }) => [write, history, projects]), [[true, false, null]]);
  assert.match(await sheet.innerText(), /One step in Claude[^]*select “Install” and confirm\. If Claude asks you to sign in, do that first/);
  const ask = await claude(t, app);
  await step("say");
  assert.match(await sheet.innerText(), /Create an Astwerk project for our work/);
  const { id } = await ask("create_project", { name: "Boat" });
  await ask("add_items", { project: id, items: [{ title: "Sails", kind: "note", parent: null }] });
  await step("done");
  assert.match(await sheet.innerText(), /There it is[^]*Saved by Claude\./);
});

test("ChatGPT that did not open can be opened again from the first steps and from its card, with the same access", async (t) => {
  const { page, base, call, card, show, dialog, confirm } = await connections(t, { apps: [".codex"], start: true }), asked = [];
  // No test starts the real app. The page is only told that it is there.
  await page.route("**/api/connect", async (route) => {
    const response = await route.fetch(), state = await response.json();
    state.apps.find(({ id }) => id === "chatgpt").installed = true;
    return route.fulfill({ response, json: state });
  });
  page.on("request", (request) => { if (request.url().endsWith("/api/connect/app")) asked.push(request.postDataJSON()); });
  const sheet = page.locator("#start"), grants = async () => (await call("GET", "/api/connect")).grants.map(({ app, write, projects }) => [app, write, projects]);
  await page.goto(base);
  await sheet.locator("[data-act=connect-app]", { hasText: "ChatGPT" }).click();
  await dialog.locator(".facts").waitFor();
  await confirm();
  await sheet.locator("[data-step=wait]").waitFor();
  assert.match(await sheet.innerText(), /Connect Astwerk in ChatGPT Desktop\..*Plugins → Personal first\. Start a new local chat on this computer\./);
  await sheet.locator("[data-again]", { hasText: "Open again" }).click();
  await until(() => asked.length === 2);
  await show();
  await card("chatgpt").locator("[data-again]").click();
  await until(() => asked.length === 3);
  assert.deepEqual(asked.map(({ app, access }) => [app, access?.write]), [["chatgpt", true], ["chatgpt", undefined], ["chatgpt", undefined]]);
  await card("chatgpt").and(page.locator("[data-state=wartet]")).waitFor();
  assert.deepEqual(await grants(), [["chatgpt", true, null]]);
  // The page keeps asking while it waits. An answer that is still on its way must not outlive the test.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("R09/M1: what was allowed in an empty Astwerk does not cover a project that appears before the click", async (t) => {
  const { page, base, call, dialog, confirm, toast } = await connections(t, { apps: [".config/Claude"], start: true });
  await page.goto(base);
  await page.locator("#start [data-act=connect-app]", { hasText: "Claude" }).click();
  await dialog.locator(".facts").waitFor();
  await call("POST", "/api/projects", { name: "Diary" });
  await confirm();
  await toast("changed");
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
});

test("R09: with everything in the trash one click connects, and the question names what would come back", async (t) => {
  const { page, call, project, card, dialog, show, confirm } = await connections(t, { apps: [".config/Claude"] });
  const at = async (list, id) => ({ expected_revision: (await call("GET", `/api/${list}`)).find((each) => each.id === id).rev });
  const trash = async (id) => call("POST", `/api/projects/${id}/trash`, await at("projects", id)), { id: closed } = await call("POST", "/api/projects", { name: "Closed" });
  await call("PATCH", `/api/projects/${closed}`, { ...await at("projects", closed), aiAccess: "none" });
  for (const id of [closed, project]) await trash(id);
  await show();
  await card("claude-desktop").locator("[data-act=connect-app]").click();
  const means = () => dialog.locator(".grant-meaning").innerText();
  assert.match(await means(), /Reads and adds to\s+Every project you create later\s+Once restored from the trash\s+Garden\s+Goes to Anthropic/);
  await confirm();
  await card("claude-desktop").and(page.locator("[data-state=wartet]")).waitFor();
  assert.deepEqual((await call("GET", "/api/connect")).grants.map(({ write, projects }) => [write, projects]), [[true, null]]);

  // Once something is back, the choice is explicit again. What stays in the trash only matters to whom all projects are open.
  await call("POST", `/api/projects/${project}/restore`, await at("trash", project));
  await trash((await call("POST", "/api/projects", { name: "Diary" })).id);
  await call("DELETE", "/api/connect/grants/claude-desktop");
  await page.reload();
  await card("claude-desktop").locator("[data-act=connect-app]").click();
  assert.ok(await dialog.locator("[value=go]").isDisabled());
  assert.doesNotMatch(await means(), /trash/);
  await dialog.locator("[name=g-scope][value=all]").check();
  assert.match(await means(), /Only reads\s+Garden and every project you create later\s+Once restored from the trash\s+Diary/);
});

test("the page fits a phone", async (t) => {
  const { page, show, card, dialog } = await connections(t, { apps: [".config/Claude", ".codex", ".gemini"], phone: true });
  await show();
  const fits = (selector) => page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth);
  assert.ok(await fits("#view"));
  await card("claude-desktop").locator("[data-act=connect-app]").click();
  assert.ok(await fits("#dialog"));
  await dialog.locator("summary").click();
  assert.ok(await fits("#dialog"));
});

test("R09: connecting a new local app requires explicit scope and starts read-only", async t => {
  const { project, call, card, show, dialog, confirm } = await connections(t, { apps: [".cursor"] });
  await call("POST", "/api/projects", { name: "Separate" });
  await show();
  await card("cursor").locator("[data-act=connect-app]").click();
  assert.ok(await dialog.locator('[name=g-write][value=""]').isChecked());
  assert.ok(await dialog.locator('[name=g-scope][value=some]').isChecked());
  assert.equal(await dialog.locator('[name=g-project]:checked, [name=g-history]:checked').count(), 0);
  assert.ok(await dialog.locator("[value=go]").isDisabled());
  await dialog.locator('[name=g-project][value="' + project + '"]').check();
  await confirm();
  await until(async () => (await call("GET", "/api/connect")).grants.length === 1);
  const [rights] = (await call("GET", "/api/connect")).grants;
  assert.equal(rights.write, false);
  assert.equal(rights.history, false);
  assert.deepEqual(rights.projects.map(p => p.id), [project]);
});

test("R09/P01: a stale desktop disconnect cannot remove a newer grant", async t => {
  const { project, page, call, show, confirm, dialog } = await connections(t, { apps: [".cursor"] });
  await call("POST", "/api/connect/app", { app: "cursor", access: { write: true, projects: null } });
  await show();
  await page.locator('[data-grant="cursor"] [data-act="revoke-grant"]').click();
  await dialog.waitFor();
  const changed = await call("PATCH", "/api/connect/grants/cursor", { write: false, projects: [project] });
  const result = page.waitForResponse(response => response.url().includes("/api/connect/grants/cursor") && response.request().method() === "DELETE");
  await confirm();
  assert.equal((await result).status(), 409);
  assert.deepEqual((await call("GET", "/api/connect")).grants, changed.grants);
  await until(async () => /changed/i.test(await page.locator("#toast").innerText()));
  await page.locator('[data-grant="cursor"] [data-act="revoke-grant"]').click();
  await confirm();
  await until(async () => !(await call("GET", "/api/connect")).grants.length);
});

test("R09/M1: a duplicate project name identifies exactly one numeric destination and one grant", async t => {
  const { page, project, call, card, show, dialog, confirm } = await connections(t, { apps: [".cursor"] });
  const other = await call("POST", "/api/projects", { name: "Garden" });
  await show();
  await card("cursor").locator("[data-act=connect-app]").click();
  for (const id of [project, other.id]) {
    const marker = "#" + id;
    assert.ok((await dialog.locator('label:has([name=g-project][value="' + id + '"])').textContent()).includes(marker));
    assert.ok((await page.locator('#chat-project option[value="' + id + '"]').textContent()).includes(marker));
    assert.ok((await page.locator('.access-row[data-key="p-' + id + '"] .ar-name').textContent()).includes(marker));
    assert.ok((await page.locator('#side .proj[data-id="' + id + '"]').textContent()).includes(marker));
  }
  await dialog.locator('[name=g-project][value="' + other.id + '"]').check();
  const summary = await dialog.locator(".grant-meaning").textContent();
  for (const id of [project, other.id]) assert.ok(summary.includes("#" + id));
  await confirm();
  await until(async () => (await call("GET", "/api/connect")).grants.length === 1);
  assert.deepEqual((await call("GET", "/api/connect")).grants[0].projects.map(p => p.id), [other.id]);
});

test("R09: unblocking a project after the permission dialog opened needs fresh consent", async t => {
  const { page, project, call, card, show, dialog, confirm } = await connections(t, { apps: [".cursor"] });
  const access = async aiAccess => call("PATCH", "/api/projects/" + project, { aiAccess, expected_revision: (await call("GET", "/api/projects/" + project + "/rev")).rev });
  await access("none");
  await show();
  await card("cursor").locator("[data-act=connect-app]").click();
  await dialog.locator('[name=g-project][value="' + project + '"]').check();
  await access("write");
  const response = page.waitForResponse(r => r.url().endsWith("/api/connect/app"));
  await confirm();
  assert.equal((await response).status(), 409);
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
});

test("somebody moved Astwerk: it says so by itself, and one click on the card connects again with the same access", async t => {
  const { home, call, card, page, dialog, project, base } = await connections(t);
  await call("POST", "/api/connect/app", { app: "cursor", access: { write: false, projects: [project] } });
  const file = path.join(home, ".cursor/mcp.json"), config = JSON.parse(fs.readFileSync(file, "utf8")), { command } = config.mcpServers.astwerk, old = path.join(home, "Downloads", "Astwerk-Linux-x64.AppImage");
  config.mcpServers.astwerk.command = old;
  fs.writeFileSync(file, JSON.stringify(config));
  const [grant] = (await call("GET", "/api/connect")).grants;
  await page.goto(`${base}/`);
  const notice = page.locator("#toast", { hasText: "Astwerk has moved. No longer connected: Cursor" });
  await notice.waitFor();
  await notice.getByRole("button", { name: "Connect again" }).click();
  await card("cursor").and(page.locator("[data-state=verschoben]")).waitFor();
  await until(async () => (await card("cursor").boundingBox()).y < page.viewportSize().height, "the card is in sight");
  assert.match(await card("cursor").innerText(), /Astwerk has moved\s+Cursor still looks for it in the old place: .*Downloads\/Astwerk-Linux-x64\.AppImage\s+Next step: “Connect again” tells Cursor the new place\. What it may see stays the same\./);
  await card("cursor").getByRole("button", { name: "Connect again" }).click();
  await card("cursor").and(page.locator("[data-state=verbunden]")).waitFor();
  assert.equal(await dialog.isVisible(), false, "what it may see was decided before");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.astwerk.command, command);
  assert.deepEqual((await call("GET", "/api/connect")).grants, [grant]);
});
