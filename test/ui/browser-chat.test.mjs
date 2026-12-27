// The plugin and ChatGPT callback stay local, including during an opt-in
// run against a temporary Cloudflare tunnel. No ChatGPT account required.
import assert from "node:assert/strict";
import { test } from "node:test";
import { listenRelay } from "../../src/relay/server.mjs";
import { chat, oauth, register } from "../relay-client.mjs";
import { astwerk } from "./page.mjs";

const tunnel = process.env.ASTWERK_TEST_QUICK_TUNNEL;
async function relayFor(t) {
  if (tunnel) {
    assert.match(tunnel, /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/);
    return tunnel;
  }
  const relay = await listenRelay({ test: true });
  t.after(() => relay.close());
  return relay.base;
}

test("B140 · A phone can consent, use the installed plugin and disconnect from Your AI", async (t) => {
  const relay = await relayFor(t);
  const { page, context, base, project, call } = await astwerk(t, { relay, phone: true, language: "de" });
  await call("POST", "/api/projects", { name: "Do not share" });
  const login = oauth(relay, await register(relay), tunnel ? "astwerk:read" : "astwerk:read astwerk:write");
  let callback;
  await context.route("https://chatgpt.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<p>Example ChatGPT</p>" }));
  await context.route(relay + "/approve", async (route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.status() === 303) callback = response.headers().location;
    await route.fulfill({ contentType: "text/html", body: "<p>Callback " + response.status() + "</p>" });
  });
  const area = page.locator("[data-web]"), dialog = page.locator("#dialog"), confirm = dialog.locator("[value=go]");
  await page.goto(base + "/#/integrations");
  await area.waitFor();
  const start = performance.now();
  await area.getByRole("button", { name: "ChatGPT im Browser verbinden" }).tap();
  assert.ok(await confirm.isDisabled());
  assert.ok(await dialog.locator('[name=g-write][value=""]').isChecked());
  await dialog.locator(`[name=g-project][value="${project}"]`).check();
  await confirm.tap();
  const code = await area.locator("[data-pairing]").innerText();
  assert.equal(await area.locator(".copy").innerText(), relay + "/mcp");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const [approval] = await Promise.all([context.waitForEvent("page"), area.getByRole("link", { name: "ChatGPT-Plugins öffnen" }).tap()]);
  approval.setDefaultTimeout(tunnel ? 15000 : 6000);
  await approval.waitForLoadState();
  assert.equal(approval.url(), "https://chatgpt.com/plugins");
  await approval.goto(login.url);
  await approval.locator("#code").fill(code);
  assert.ok(await approval.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await approval.locator("button[value=approve]").tap();
  await approval.locator("p", { hasText: "Callback 303" }).waitFor();
  const response = await login.exchange(login.callback(callback));
  assert.equal(response.status, 200);
  const { access_token } = await response.json();
  const client = await chat(t, relay, access_token);
  const received = await client.list();
  assert.deepEqual(received.map(({ name, access }) => [name, access]), [["Garden", "read"]]);
  t.diagnostic("Simulated installed plugin, from Your AI through list_projects, 5 selections + code transcription: " + Math.round(performance.now() - start) + " ms");
  await area.getByText("ChatGPT hat diese Verbindung genutzt.").waitFor();
  assert.equal(await page.locator("[data-pairing]").count(), 0);
  await area.locator("[data-act=edit-grant]").tap();
  await dialog.locator('[name=g-write][value="1"]').check();
  await confirm.tap();
  await page.locator("[data-grant=chatgpt-web]").getByText(/Lesen und/).waitFor();
  // Increasing local permissions cannot expand a read-only OAuth scope.
  assert.equal((await client.list())[0].access, tunnel ? "read" : "write");
  await area.locator("[data-act=revoke-grant]").tap();
  await confirm.tap();
  await area.locator("[data-act=connect-web]").waitFor();
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
  assert.equal((await fetch(relay + "/mcp", { headers: { authorization: "Bearer " + access_token } })).status, 401);
});

test("B140 · Cancelling the code leaves copy and paste available and a fresh attempt possible", async (t) => {
  const { page, base, project, call } = await astwerk(t, { relay: await relayFor(t) });
  await page.goto(base + "/#/integrations");
  async function pair() {
    await page.locator("[data-act=connect-web]").click();
    await page.locator(`#dialog [name=g-project][value="${project}"]`).check();
    await page.locator("#dialog [value=go]").click();
    return page.locator("[data-pairing]").innerText();
  }
  const first = await pair();
  await page.locator("[data-web] [data-act=cancel-app]").click();
  await page.locator("[data-act=connect-web]").waitFor();
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
  assert.ok(await page.locator("[data-act=browser-paste]").isVisible());
  assert.notEqual(await pair(), first);
});

test("R09/N13: an earlier pairing screen cannot cancel its replacement", async t => {
  const relay = await relayFor(t);
  const { page, base, project, call } = await astwerk(t, { relay });
  const access = { write: false, projects: [project] };
  await call("POST", "/api/connect/web", { access });
  await page.goto(base + "/#/integrations");
  const cancel = page.locator('[data-web] [data-act="cancel-app"]');
  await cancel.waitFor();
  const begin = await call("GET", "/api/connect");
  await call("DELETE", "/api/connect/grants/chatgpt-web");
  await call("POST", "/api/connect/web", { access });
  const response = page.waitForResponse(res => res.url().includes("/api/connect/grants/chatgpt-web") && res.request().method() === "DELETE");
  await cancel.click();
  assert.equal((await response).status(), 409);
  const after = await call("GET", "/api/connect");
  assert.ok(after.browser.pending);
  assert.notEqual(after.browser.pendingRevision, begin.browser.pendingRevision);
  await call("DELETE", "/api/connect/grants/chatgpt-web");
});
