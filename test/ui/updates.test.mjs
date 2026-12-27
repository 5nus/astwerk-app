// Updates of the installed app: what its section says and offers in every state, and the hint on the page. The answers
// of the server are played here; what stands behind them is covered by test/updates.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { astwerk } from "./page.mjs";

const RELEASE = { version: "9.1.0", released: "2027-01-04", notes: { en: "- Faster search\n- **Safer** backups", de: "- Schnellere Suche" }, size: 130_023_424 };
/** `now` is what the server says; `on` answers a request ("check", "download", "install" or a change of the setting). */
async function updates(t, state, { on = {}, ...options } = {}) {
  // WebKit does not let a test answer in the place of the server once a service worker stands between them.
  const own = await astwerk(t, { context: { serviceWorkers: "block" }, ...options }), { page, base } = own, asked = [];
  const play = { now: { state: "available", version: "1.7.0", mode: "notify", checked: null, release: RELEASE, replaces: true, progress: null, error: null, ...state }, asked };
  await page.route(/\/api\/updates/, async (route) => {
    const request = route.request(), what = request.url().split("/api/updates")[1].slice(1) || request.method();
    if (what !== "GET") asked.push(what);
    const change = what === "PATCH" ? request.postDataJSON() : await on[what]?.(play);
    if (change?.status) return route.fulfill({ status: change.status, json: { error: change.error } });
    play.now = { ...play.now, ...change };
    await route.fulfill({ json: play.now });
  });
  const section = page.locator("[data-section=updates]"), at = (name) => section.locator(`[data-state=${name}]`).waitFor();
  const show = async () => { await page.goto(`${base}/#/settings`); await section.waitFor(); };
  return { ...own, play, asked, section, at, show, press: (act) => section.locator(`[data-act=${act}]`).click(), text: () => section.innerText() };
}

test("a new version: fetch, wait, install", async (t) => {
  const progress = (done) => ({ state: "downloading", progress: { done, total: RELEASE.size } });
  const { play, asked, section, at, show, press, text } = await updates(t, {}, { on: { download: () => progress(0), install: () => new Promise((resolve) => setTimeout(resolve, 200, { state: "installed" })) } });
  await show();
  assert.match(await text(), /Astwerk 1\.7\.0 is running[^]*Version 9\.1\.0 is available\s+Download \(124 MiB\)[^]*What’s new in 9\.1\.0/);
  await section.locator("summary").click();
  assert.equal(await section.locator(".md li strong").innerText(), "Safer");
  await press("update-download");
  await at("downloading");
  play.now = { ...play.now, ...progress(RELEASE.size / 2) };
  await section.locator(".app-detail", { hasText: "62 MiB of 124 MiB" }).waitFor();
  assert.ok(await section.locator("details").evaluate((el) => el.open), "what somebody reads stays open meanwhile");
  play.now = { ...play.now, state: "ready", progress: null };
  await at("ready");
  await press("update-install");
  await at("installing");
  await at("installed");
  assert.deepEqual(asked, ["download", "install"]);
});

test("looking by hand, refused files and no network", async (t) => {
  const answers = [{ state: "current", release: null, checked: new Date().toISOString(), error: null }, { state: "offline", release: null, error: "Keine Verbindung zur Update-Adresse." }, { state: "rejected", error: "Die Versionsdatei ist nicht von Astwerk unterschrieben. Es wurde nichts geladen." }, { status: 500, error: "Unerwarteter Fehler" }];
  const { page, section, at, show, press, text } = await updates(t, { state: "idle", release: null }, { on: { check: () => answers.shift() } });
  await show();
  assert.match(await text(), /Not checked yet/);
  await press("update-check");
  await at("current");
  assert.match(await text(), /This is the newest version\s+Last checked just now/);
  await press("update-check");
  await at("offline");
  assert.match(await text(), /No connection to the update address\s+[^]*Astwerk works without it/);
  await press("update-check");
  await at("rejected");
  assert.match(await text(), /The update was refused\s+The version file is not signed by Astwerk/);
  await press("update-check");
  await page.locator("#toast.error").waitFor();
  await at("rejected");
  await section.locator("[data-choice=off]").click();
  await section.locator("[data-choice=off][aria-checked=true]").waitFor();
});

test("where Astwerk cannot replace itself, the website has the new version", async (t) => {
  const { section, show } = await updates(t, { replaces: false, release: { ...RELEASE, size: null } }, { language: "de" });
  await show();
  assert.equal(await section.locator("a.btn").getAttribute("href"), "https://astwerk.app/de/download/");
  assert.equal(await section.locator("[data-act=update-download]").count(), 0);
  assert.match(await section.innerText(), /Schnellere Suche|Neu in 9\.1\.0/);
});

test("the page tells once per version, and only when there is something to do", async (t) => {
  const { page, play, asked, open } = await updates(t, { mode: "auto" }, { on: { install: () => ({ state: "installed" }) } });
  const toast = page.locator("#toast", { hasText: "Astwerk 9.1.0" }), watch = async () => { await open("dashboard"); await page.reload(); await page.evaluate(async () => (await import("/settings/updates.js")).watchUpdates()); await page.waitForTimeout(250); };
  // With "auto" it is fetched without a word; only the finished package is news.
  await watch();
  assert.equal(await toast.isVisible(), false);
  play.now = { ...play.now, state: "ready" };
  await watch();
  assert.match(await toast.innerText(), /Astwerk 9\.1\.0 is ready to install/);
  await toast.locator("button", { hasText: "What’s new?" }).click();
  assert.match(await page.locator("#dialog").innerText(), /Faster search[^]*Later\s+Restart and install/);
  await page.locator("#dialog [value=go]").click();
  await page.waitForTimeout(250);
  assert.deepEqual(asked, ["install"]);
  await watch();
  assert.equal(await toast.isVisible(), false, "not a second time");
  play.now = { ...play.now, state: "ready", release: { ...RELEASE, version: "9.2.0" } };
  await watch();
  assert.match(await page.locator("#toast").innerText(), /Astwerk 9\.2\.0/);
});
