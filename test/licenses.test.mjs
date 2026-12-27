// Whoever passes on Astwerk passes on the work of others. Their licences belong into every package, and people can read them in the app.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { HOST, through } from "../src/desktop/bridge.mjs";
import { createServer } from "../src/server/http.mjs";
import { parseLicenses, printLicenses } from "../src/server/licenses.mjs";
import { VERSION } from "../src/server/version.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { build, shipped } from "../tools/licenses.mjs";

const read = (name) => fs.readFileSync(path.join(import.meta.dirname, "..", name), "utf8").replaceAll("\r\n", "\n"), software = parseLicenses(read("THIRD-PARTY-LICENSES.txt"));

test("every package of package-lock.json that is shipped has its version, licence and text in the file", () => {
  const all = shipped();
  assert.ok(all.length > 20, "for all systems");
  for (const { name, version, license, system } of all) {
    const entry = system ? software.find(({ text }) => text.split("\n").includes(`${name} ${version}`)) : software.find((each) => each.name === `${name} ${version}`);
    assert.equal(entry?.license, license, `${name} ${version}: node tools/licenses.mjs`);
  }
  for (const { name, source, text } of software) {
    assert.match(source, /^https:\/\/\S+$/, name);
    assert.ok(text.length > 500, name);
  }
  // Nothing but the licence of Electron covers the frame, and the icons and typefaces are no packages.
  for (const start of ["electron ", "Lucide", "Hanken Grotesk", "Klee One", "Caveat", "Skia ", "AppImage runtime ", "NSIS "]) assert.ok(software.some(({ name }) => name.startsWith(start)), start);
});

test("the file is the one tools/licenses.mjs writes from what is installed", () => assert.ok(read("THIRD-PARTY-LICENSES.txt") === build(), "node tools/licenses.mjs"));

test("the entries survive being written and read, whatever a text looks like", () => {
  const entries = [{ name: "a 1", license: "MIT", source: "https://a.example", text: "One\n\n====\n\n  Two" }, { name: "@b/c 2 (in a)", license: "ISC, MIT", source: "https://b.example", text: `${"=".repeat(80)}\nThree` }];
  assert.deepEqual(parseLicenses(`Before\n\n${printLicenses(entries)}`), entries);
  assert.deepEqual(parseLicenses("Before\n"), []);
});

test("the app hands out its licence, those of the software in it and the page of Electron", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-licenses-")), page = path.join(dir, "credits.html");
  const db = openWorkspace(path.join(dir, "data"));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const get = async (options, url) => { const answer = await through(createServer(db, { host: HOST, ...options }))(new Request(`astwerk://${HOST}/api${url}`)); return { status: answer.status, type: answer.headers.get("content-type"), policy: answer.headers.get("content-security-policy"), text: await answer.text() }; };

  const own = fs.existsSync("LICENSE") ? { name: JSON.parse(read("package.json")).license, text: read("LICENSE").trimEnd() } : null;
  assert.deepEqual(JSON.parse((await get({}, "/licenses")).text), { version: VERSION, license: own, credits: false });
  assert.deepEqual(JSON.parse((await get({}, "/licenses/software")).text), { software });
  assert.equal((await get({}, "/licenses/credits")).status, 404, "without Electron there is no Chromium");

  fs.writeFileSync(page, "<!doctype html><html><head><title>Credits</title></head><body>Chromium</body></html>");
  assert.equal(JSON.parse((await get({ credits: page }, "/licenses")).text).credits, true);
  const credits = await get({ credits: page }, "/licenses/credits");
  assert.deepEqual([credits.status, credits.type], [200, "text/html; charset=utf-8"]);
  assert.match(credits.text, /<style>.*<\/style><\/head><body>Chromium/s);
  assert.match(credits.policy, /default-src 'self'/, "it cannot fetch anything");
});
