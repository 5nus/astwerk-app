// Updates against two local servers: one stands for the website with the version file, one for the download address.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { compareVersions, installers, platformOf } from "../src/shared/release.mjs";
import { writeConnectionFile } from "../src/server/connections.mjs";
import { packageCatalog, publishSkills } from "../src/server/skill-update.mjs";
import { BUNDLED_SKILLS, loadBundledSkill, skillCatalog } from "../src/server/skills.mjs";
import { signedBytes, updater } from "../src/server/updates.mjs";
import { RELEASES } from "../src/server/version.mjs";
import { startInstance } from "../tools/instance.mjs";

const pair = () => { const { publicKey, privateKey } = generateKeyPairSync("ed25519"); return { privateKey, text: publicKey.export({ format: "der", type: "spki" }).toString("base64") }; };
const own = pair(), foreign = pair(), later = pair();
const signed = (release, ...keys) => JSON.stringify({ ...release, signatures: (keys.length ? keys : [["a", own]]).map(([key, { privateKey }]) => ({ key, value: sign(null, signedBytes(release), privateKey).toString("base64") })) });
async function serve(t, answer) {
  const seen = [], server = http.createServer((req, res) => { seen.push({ url: req.url, method: req.method, headers: req.headers }); answer(req, res); });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const stop = () => new Promise((done) => { server.close(done); server.closeAllConnections(); });
  t.after(() => server.listening && stop());
  return { base: `http://127.0.0.1:${server.address().port}/`, seen, stop };
}
/** A release on two servers and an installation of version 1.0.0. */
async function release(t, { version = "1.1.0", bytes = randomBytes(300_000), pack = {}, keys = { a: own.text } } = {}) {
  const site = { text: null, status: 200 }, store = { answer: null }, folder = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-updates-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const pages = await serve(t, (_, res) => { res.writeHead(site.status, { "Content-Type": "application/json", ETag: '"1"', "Set-Cookie": "id=1" }); res.end(site.text); });
  const downloads = await serve(t, (req, res) => {
    if (store.answer?.(req, res)) return;
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    res.writeHead(from ? 206 : 200, { "Content-Length": bytes.length - from, ...(from && { "Content-Range": `bytes ${from}-${bytes.length - 1}/${bytes.length}` }) });
    res.end(bytes.subarray(from));
  });
  const content = { version, released: "2026-12-25", notes: { de: "Neu", en: "New" }, packages: [{ platform: "linux", arch: "x64", kind: "AppImage", url: `${downloads.base}${version}/Astwerk-linux-x64.AppImage`, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), ...pack }] };
  site.text = signed(content);
  const target = path.join(folder, "Astwerk.AppImage"), source = { feed: `${pages.base}updates/stable.json`, downloads: downloads.base, keys }, installs = [];
  fs.writeFileSync(target, "alt");
  const install = { kind: "AppImage", async run(file, { check, restart }) { fs.copyFileSync(file, `${target}.neu`); install.before?.(`${target}.neu`); await check(`${target}.neu`); fs.renameSync(`${target}.neu`, target); installs.push(restart); } };
  const start = (options = {}) => updater({ source, folder: path.join(folder, "updates"), install, version: "1.0.0", arch: "x64", ...options });
  const files = () => fs.readdirSync(path.join(folder, "updates")).filter((name) => /^[a-f0-9]{32}\./.test(name));
  return { site, store, pages, downloads, content, bytes, target, install, installs, start, files };
}

test("checks, loads and installs a genuine release", async (t) => {
  const { start, target, bytes, installs, pages, downloads, files } = await release(t), updates = start();
  assert.equal(updates.state().state, "idle");
  const found = await updates.check();
  assert.deepEqual([found.state, found.release.version, found.release.notes.de, found.release.size], ["available", "1.1.0", "Neu", bytes.length]);
  assert.equal(downloads.seen.length, 0, "a check loads no package");
  assert.equal((await updates.download()).state, "ready");
  assert.equal(fs.readFileSync(target, "utf8"), "alt", "loading changes nothing yet");
  assert.equal((await updates.install()).state, "installed");
  assert.deepEqual(fs.readFileSync(target), bytes);
  assert.deepEqual(installs, [true]);
  assert.equal(pages.seen.length, 1, "the version file comes from the website, the package from the download address");
  assert.deepEqual(downloads.seen.map(({ url }) => url), ["/1.1.0/Astwerk-linux-x64.AppImage"]);
  // The new version starts, finds itself up to date and clears away.
  const next = start({ version: "1.1.0" });
  assert.equal((await next.check()).state, "current");
  assert.deepEqual(files(), []);
});

test("the request says nothing about the person or the computer", async (t) => {
  const { start, pages, downloads } = await release(t);
  for (const version of ["1.0.0", "0.9.0"]) { const updates = start({ version }); await updates.check(); await updates.download(); }
  const requests = pages.seen.map(({ url, method, headers: { host, ...headers } }) => ({ url, method, headers }));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1], "every installation asks the same");
  assert.equal(requests[0].url, "/updates/stable.json");
  for (const { headers } of [...pages.seen, ...downloads.seen]) {
    assert.equal(headers["user-agent"], "Astwerk");
    assert.deepEqual(Object.keys(headers).filter((name) => !["host", "connection", "accept", "accept-encoding", "accept-language", "cache-control", "pragma", "sec-fetch-mode", "user-agent"].includes(name)), []);
    assert.equal(headers["accept-language"], "*");
  }
});

test("without a network Astwerk keeps what it has", async (t) => {
  const { start, pages, downloads, site } = await release(t), first = start();
  await first.check();
  await first.download();
  await pages.stop();
  await downloads.stop();
  const again = start();
  assert.equal(again.state().state, "ready", "a loaded update needs no network");
  const { state, error } = await again.check();
  assert.equal(state, "ready");
  assert.match(error, /Keine Verbindung/);
  assert.equal((await again.install()).state, "installed");

  const other = await release(t);
  other.site.status = 503;
  assert.equal((await other.start().check()).state, "offline");
  Object.assign(other.site, { status: 200, text: "<html>Bitte im WLAN anmelden</html>" });
  assert.equal((await other.start().check()).state, "offline", "a login page of a network is no attack");
  assert.equal(site.status, 200);
});

test("nothing foreign, changed or older is used", async (t) => {
  const { site, content, start, downloads } = await release(t), result = async () => { const { state, error, release: shown } = await start().check(); return [state, shown, error]; };
  for (const [text, why] of [
    [signed(content, ["a", foreign]), "signed by someone else"],
    [signed(content, ["b", foreign]), "signed with an unknown key"],
    [JSON.stringify(content), "not signed"],
    [JSON.stringify({ ...JSON.parse(site.text), version: "9.0.0" }), "changed after signing"],
    [JSON.stringify({ ...JSON.parse(site.text), extra: true }), "extended after signing"],
    [signed({ ...content, packages: [{ ...content.packages[0], url: "https://example.org/Astwerk.AppImage" }] }), "package from another address"],
    [signed({ ...content, packages: [{ ...content.packages[0], url: `${downloads.base}../x` }] }), "address with a detour"],
    [signed({ ...content, packages: [{ ...content.packages[0], sha256: "x" }] }), "no checksum"],
    [signed({ ...content, version: "latest" }), "no version"],
    ["null", "nothing"], ["[]", "a list"], [JSON.stringify({ signatures: [null, {}, { key: "__proto__", value: "" }] }), "broken signatures"],
    [" ".repeat(300_000), "too large"],
  ]) {
    site.text = text;
    const [state, shown, error] = await result();
    assert.equal(state, "rejected", `${why}: ${error}`);
    assert.equal(shown, null, why);
  }
  for (const version of ["1.0.0", "0.9.9", "1.0.0-beta.1"]) {
    site.text = signed({ ...content, version });
    assert.deepEqual((await result()).slice(0, 2), ["current", null], `${version} is not newer`);
  }
  assert.equal(downloads.seen.length, 0);
});

test("keys can be replaced: one known signature is enough", async (t) => {
  const { site, content, start } = await release(t, { keys: { a: own.text, b: later.text } });
  site.text = signed(content, ["b", later]);
  assert.equal((await start().check()).state, "available");
  site.text = signed(content, ["x", foreign], ["a", own]);
  assert.equal((await start().check()).state, "available");
});

test("without a backup beforehand nothing is installed, and the update stays ready", async (t) => {
  const { start, target, installs } = await release(t), old = fs.readFileSync(target), order = [];
  let full = true;
  const updates = start({ before: async () => { order.push("backup"); if (full) throw new Error("Auf dem Datenträger ist nicht genug Platz."); } });
  await updates.check(); await updates.download();
  const { state, error } = await updates.install();
  assert.deepEqual([state, error, installs, fs.readFileSync(target)], ["ready", "Vor dem Update ließ sich keine Sicherung anlegen: Auf dem Datenträger ist nicht genug Platz. Astwerk läuft unverändert weiter.", [], old]);
  full = false;
  assert.equal((await updates.install()).state, "installed");
  assert.deepEqual([order, installs], [["backup", "backup"], [true]]);
});

test("a changed package is deleted, also just before it is installed", async (t) => {
  const { start, store, bytes, files, install, target, installs } = await release(t), wrong = Buffer.from(bytes);
  wrong[1000] ^= 1;
  store.answer = (_, res) => res.end(wrong);
  const updates = start();
  await updates.check();
  const { state, error } = await updates.download();
  assert.equal(state, "rejected");
  assert.match(error, /Prüfsumme/);
  assert.deepEqual(files(), []);
  store.answer = null;
  await updates.check();
  await updates.download();
  fs.writeFileSync(path.join(path.dirname(target), "updates", files()[0]), wrong);
  assert.equal((await updates.install()).state, "rejected");
  await updates.check();
  await updates.download();
  install.before = (copy) => fs.writeFileSync(copy, wrong);
  assert.equal((await updates.install()).state, "rejected");
  assert.equal(fs.readFileSync(target, "utf8"), "alt");
  assert.deepEqual(installs, []);
});

test("an interrupted download goes on, a redirect is not followed", async (t) => {
  const { start, store, bytes, downloads, files } = await release(t), updates = start();
  await updates.check();
  store.answer = (req, res) => { res.writeHead(200, { "Content-Length": bytes.length }); res.write(bytes.subarray(0, 120_000), () => setTimeout(() => res.destroy(), 50)); return true; };
  const broken = await updates.download();
  assert.equal(broken.state, "available");
  assert.match(broken.error, /abgebrochen/);
  assert.match(files()[0], /\.teil$/);
  store.answer = null;
  assert.equal((await start().download()).state, "ready", "even after a restart");
  assert.match(downloads.seen.at(-1).headers.range, /^bytes=[1-9]\d*-$/);

  const other = await release(t), moved = other.start();
  await moved.check();
  other.store.answer = (_, res) => { res.writeHead(302, { Location: downloads.base }); res.end(); return true; };
  assert.equal((await moved.download()).state, "available");
  // A server that ignores the range starts over.
  other.store.answer = (req, res) => { if (req.headers.range) assert.fail("nothing to continue yet"); res.write(other.bytes.subarray(0, 9000), () => setTimeout(() => res.destroy(), 50)); return true; };
  await moved.download();
  other.store.answer = (_, res) => { res.writeHead(200, { "Content-Length": other.bytes.length }); res.end(other.bytes); return true; };
  assert.equal((await moved.download()).state, "ready");
});

test("automatic: loads by itself, only tells, or stays silent", async (t) => {
  const { start, pages, downloads, files } = await release(t), off = start();
  assert.equal(off.change({ mode: "off" }).mode, "off");
  await off.automatic();
  assert.equal(pages.seen.length, 0);
  const notify = start();
  assert.equal(notify.state().mode, "off", "the choice stays");
  notify.change({ mode: "notify" });
  await notify.automatic();
  assert.equal(notify.state().state, "available");
  assert.deepEqual([downloads.seen.length, notify.waiting()], [0, false]);
  const auto = start();
  auto.change({ mode: "auto" });
  await auto.automatic();
  assert.equal(pages.seen.length, 1, "asked today already");
  assert.equal(auto.state().state, "ready");
  assert.ok(auto.waiting() && files().length === 1);
  await auto.automatic();
  assert.equal(downloads.seen.length, 1);
  assert.throws(() => auto.change({ mode: "always" }), /Unbekannte Einstellung/);
});

test("a waiting update gives way to a newer one, and disappears when it is taken back", async (t) => {
  const { start, site, content, files, pages, target } = await release(t), updates = start();
  const nextDay = () => fs.writeFileSync(path.join(path.dirname(target), "updates", "einstellungen.json"), JSON.stringify({ mode: "auto", checked: "2026-12-01T00:00:00.000Z" }));
  const publish = (version) => { site.status = 200; site.text = signed({ ...content, version, packages: content.packages.map((pack) => ({ ...pack, url: pack.url.replace("1.1.0", version) })) }); };
  const now = () => { const { state, release: known } = updates.state(); return [state, known?.version ?? null, updates.waiting(), files().length]; };
  await updates.automatic();
  assert.deepEqual(now(), ["ready", "1.1.0", true, 1]);
  nextDay();
  publish("1.2.0");
  await updates.automatic();
  assert.deepEqual(now(), ["ready", "1.2.0", true, 1]);
  nextDay();
  site.status = 404;
  await updates.automatic();
  assert.deepEqual(now(), ["current", null, false, 0]);
  await updates.automatic();
  assert.equal(pages.seen.length, 3, "once a day, also while there is no version");
  assert.equal(start().waiting(), false, "nothing comes back after a restart");
  nextDay();
  publish("1.3.0");
  await updates.automatic();
  assert.deepEqual(now(), ["ready", "1.3.0", true, 1]);
});

test("other installations only learn of the new version", async (t) => {
  const { start, downloads } = await release(t);
  for (const options of [{ install: null }, { arch: "arm64" }]) {
    const updates = start(options), { state, release: found } = await updates.check();
    assert.deepEqual([state, found.version, found.size], ["available", "1.1.0", null]);
    assert.match((await updates.download()).error, /Website/);
  }
  assert.equal(downloads.seen.length, 0);
});

test("without a key or encryption nothing is asked", async (t) => {
  const { start, pages, downloads } = await release(t), secure = { feed: "https://example.org/v.json", downloads: "https://example.org/", keys: { a: own.text } };
  for (const source of [{ feed: pages.base, downloads: downloads.base, keys: {} }, { ...secure, feed: "http://example.org/v.json" }, { ...secure, downloads: "https://example.org" }]) {
    const updates = start({ source });
    assert.equal(updates.state().state, "unavailable");
    await updates.automatic();
    assert.throws(() => updates.check(), /nicht|keine Updates eingerichtet/);
  }
  assert.equal(pages.seen.length, 0);
  // Started from the command line, Astwerk has nothing to replace. A check by hand would ask the published address.
  const app = await startInstance(path.resolve(import.meta.dirname, ".."));
  t.after(() => app.stop());
  const { status, body } = await app.call("GET", "/api/updates");
  assert.deepEqual([status, body.state, body.replaces], [200, Object.keys(RELEASES.keys).length ? "idle" : "unavailable", false]);
});

test("versions, installers and the visitor's platform", () => {
  const order = ["0.9.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-beta.2", "1.0.0-beta.10", "1.0.0-beta.x", "1.0.0", "1.0.1", "1.10.0", "2.0.0"];
  for (const [i, a] of order.entries()) for (const [j, b] of order.entries()) assert.equal(Math.sign(compareVersions(a, b)), Math.sign(i - j), `${a} ${b}`);
  const packages = [["linux", "x64", "AppImage"], ["darwin", "arm64", "zip"], ["darwin", "x64", "dmg"], ["darwin", "arm64", "dmg"], ["win32", "x64", "exe"]].map(([platform, arch, kind]) => ({ platform, arch, kind, url: `https://downloads.example/${platform}-${arch}.${kind}` }));
  assert.deepEqual(installers({ packages }).map(({ name, arch }) => `${name} ${arch}`), ["Windows x64", "macOS x64", "macOS arm64", "Linux x64"]);
  assert.deepEqual(installers({ packages: [{ kind: "exe", url: "javascript:alert(1)" }] }), []);
  assert.deepEqual(["Mozilla/5.0 (Windows NT 10.0)", "Mozilla/5.0 (Macintosh; Intel Mac OS X)", "Mozilla/5.0 (X11; Linux x86_64)", "Mozilla/5.0 (Linux; Android 16)"].map((userAgent) => platformOf({ userAgent })), ["win32", "darwin", "linux", null]);
  assert.equal(platformOf({ userAgent: "Macintosh", maxTouchPoints: 5 }), null);
});

test("a prepared release is complete, signed and never overwritten", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-release-")), packages = path.join(dir, "dist"), out = path.join(dir, "release");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(packages);
  for (const name of ["Astwerk-2.0.0-Linux-x86_64.AppImage", "Astwerk-2.0.0-macOS-arm64.dmg", "Astwerk-2.0.0-macOS-arm64.zip", "Astwerk-2.0.0-Windows-x64.exe", "Astwerk-1.9.0-Windows-x64.exe", "Astwerk-2.0.0-Linux-x64.exe", "builder-debug.yml"]) fs.writeFileSync(path.join(packages, name), name);
  const { build, check } = await import("../tools/release.mjs"), releases = { downloads: "https://downloads.example/", keys: { a: own.text } }, wanted = { packages, out, version: "2.0.0", releases, keys: [["a", own.privateKey]], notes: { de: "Neu" } };
  await assert.rejects(build({ ...wanted, keys: [["a", foreign.privateKey]] }), /nicht von Astwerk unterschrieben/);
  const { target, feed, packages: listed } = await build(wanted);
  assert.deepEqual(listed.map(({ url }) => url.slice(releases.downloads.length)), ["2.0.0/Astwerk-Linux-x64.AppImage", "2.0.0/Astwerk-Windows-x64.exe", "2.0.0/Astwerk-macOS-arm64.dmg", "2.0.0/Astwerk-macOS-arm64.zip"]);
  assert.equal(path.relative(target, feed), path.join("pages", "updates", "stable.json"));
  assert.ok(fs.statSync(feed).size < 3000);
  assert.deepEqual(JSON.parse(fs.readFileSync(feed)).skillDigests, Object.fromEntries(BUNDLED_SKILLS.map(name => [name, loadBundledSkill(name).digest])));
  assert.equal((await check(target, releases)).version, "2.0.0");
  await assert.rejects(build(wanted), /gibt es schon/);
  fs.appendFileSync(path.join(target, "r2", "2.0.0", "Astwerk-Windows-x64.exe"), "x");
  await assert.rejects(check(target, releases), /entspricht nicht/);
});

test("N09: an older signed feed cannot displace a ready package after restart", async t => {
  const { start, site, content, files, downloads } = await release(t, { version: "1.2.0" });
  const first = start();
  await first.check();
  await first.download();
  const expected = files();
  for (const version of ["1.1.0", "1.0.0"]) {
    site.text = signed({ ...content, version, packages: content.packages.map(p => ({ ...p, url: p.url.replace("1.2.0", version) })) });
    const result = await start().check();
    assert.equal(result.release?.version, "1.2.0");
    assert.equal(result.state, "ready");
    assert.deepEqual(files(), expected);
  }
  assert.equal(downloads.seen.length, 1);
});

test("N10: insufficient free space stops an update before downloading", async t => {
  const { start, downloads, files } = await release(t);
  const updates = start();
  await updates.check();
  t.mock.method(fs, "statfsSync", () => ({ bsize: 4096, bavail: 80 }));
  const result = await updates.download();
  assert.equal(result.state, "failed");
  assert.match(result.error, /Speicherplatz/);
  assert.equal(downloads.seen.length, 0);
  assert.deepEqual(files(), []);
});

test("N10: disk full during a package write removes the partial download", async t => {
  const { start, files, target } = await release(t);
  const updates = start();
  await updates.check();
  const write = fs.writeSync;
  const mock = t.mock.method(fs, "writeSync", (fd, bytes, ...args) => {
    if (!(bytes instanceof Uint8Array)) return write(fd, bytes, ...args);
    write(fd, bytes, 0, 1);
    throw Object.assign(new Error("full"), { code: "ENOSPC", syscall: "write" });
  });
  const result = await updates.download();
  mock.mock.restore();
  assert.equal(result.state, "failed");
  assert.deepEqual(files(), []);
  assert.equal(fs.readFileSync(target, "utf8"), "alt");
  assert.equal((await updates.download()).state, "ready");
});

test("N10: disabling updates during a check stops automatic package downloads", async t => {
  const { start, downloads } = await release(t);
  const updates = start();
  const running = updates.automatic();
  updates.change({ mode: "off" });
  await running;
  assert.equal(updates.state().mode, "off");
  assert.equal(downloads.seen.length, 0);
});

test("N10: an unreadable update preference cannot enable automatic installation", async t => {
  const { start, target, pages } = await release(t);
  const updates = start();
  updates.change({ mode: "off" });
  const settings = path.join(path.dirname(target), "updates", "einstellungen.json");
  fs.writeFileSync(settings, "broken");
  const next = start();
  await next.automatic();
  assert.equal(next.state().mode, "off");
  assert.equal(pages.seen.length, 0);
  assert.equal(fs.readFileSync(settings, "utf8"), "broken");
});

test("N10/R11: version check cancels stalled body after the headers even with an uncooperative transport", async t => {
  const { start } = await release(t);
  const stop = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => stop.signal);
  let cancelled = false, timer;
  const updates = start({ request: async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from('{"version":"'));
      timer = setTimeout(() => controller.close(), 250);
      setImmediate(() => stop.abort());
    },
    cancel() { clearTimeout(timer); cancelled = true; },
  })) });
  const result = await updates.check();
  assert.equal(result.state, "offline");
  assert.ok(cancelled);
});

test("N10/R06: an interrupted package cannot redirect a write to an unrelated file", async t => {
  const { start, content, target, downloads } = await release(t), updates = start();
  await updates.check();
  const part = path.join(path.dirname(target), "updates", content.packages[0].sha256.slice(0, 32) + ".AppImage.teil");
  for (const kind of ["symlink", "link"]) {
    if (kind === "link") fs.linkSync(target, part);
    else fs.symlinkSync(target, part);
    const result = await updates.download();
    assert.equal(result.state, "rejected");
    assert.equal(fs.readFileSync(target, "utf8"), "alt");
    assert.equal(downloads.seen.length, 0);
    fs.unlinkSync(part);
  }
  assert.equal((await updates.download()).state, "ready");
});

test("N10: update cleanup and temporary settings leave similarly named files alone", async t => {
  const { start, target } = await release(t), folder = path.join(path.dirname(target), "updates");
  fs.mkdirSync(folder);
  const own = path.join(folder, "a".repeat(32) + ".notes");
  fs.writeFileSync(own, "my notes");
  fs.symlinkSync(target, path.join(folder, "einstellungen.json.neu"));
  const updates = start();
  updates.change({ mode: "notify" });
  assert.equal(fs.readFileSync(target, "utf8"), "alt");
  assert.equal((await updates.check()).state, "available");
  assert.equal(fs.readFileSync(own, "utf8"), "my notes");
});

test("N10/R06: substituted update directory cannot enable unattended installs or clear another folder", async t => {
  const { start, target, pages } = await release(t), root = path.dirname(target), folder = path.join(root, "other");
  fs.mkdirSync(folder);
  const other = path.join(folder, "version.json");
  fs.writeFileSync(other, "unrelated");
  fs.symlinkSync(folder, path.join(root, "updates"), "dir");
  const updates = start();
  await updates.automatic();
  assert.equal(updates.state().mode, "off");
  assert.equal(pages.seen.length, 0);
  assert.throws(() => updates.change({ mode: "auto" }), { status: 502 });
  assert.equal(fs.readFileSync(other, "utf8"), "unrelated");
});

test("N09: a newer announcement without a package survives restart and keeps the lower bound", async t => {
  const { start, site, content } = await release(t);
  const older = site.text;
  site.text = signed({ ...content, version: "2.0.0", packages: [] });
  assert.equal((await start().check()).release.version, "2.0.0");
  site.text = older;
  const result = await start().check();
  assert.equal(result.release.version, "2.0.0");
  assert.equal(result.release.size, null);
});

test("N09/R06: an edited package during the safety backup cannot reach the installer", async t => {
  const { start, install, target, files, bytes } = await release(t);
  let ran = false;
  const updates = start({ install: { ...install, async run() { ran = true; } },
    before: async () => fs.writeFileSync(path.join(path.dirname(target), "updates", files()[0]), Buffer.alloc(bytes.length)) });
  await updates.check();
  await updates.download();
  assert.equal((await updates.install()).state, "rejected");
  assert.equal(ran, false);
  assert.equal(fs.readFileSync(target, "utf8"), "alt");
});

test("N10: update refusal on a private 12 MiB volume leaves space to write and reopen a note", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-updates-disk-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const probe = spawnSync("unshare", ["-Urm", "mount", "-t", "tmpfs", "-o", "size=12m", "tmpfs", temp]);
  if (probe.status !== 0) return t.skip("no private tmpfs here");
  const release = signed({ version: "2.0.0", packages: [{ kind: "AppImage", arch: "x64", platform: "linux", url: "https://example.invalid/2.0.0/A.AppImage", size: 151_000_000, sha256: "f".repeat(64) }] });
  const script = `import fs from "node:fs";
    import assert from "node:assert/strict";
    import { openWorkspace } from "${new URL("../src/server/workspace.mjs", import.meta.url).href}";
    import { updater } from "${new URL("../src/server/updates.mjs", import.meta.url).href}";
    import { createProject } from "${new URL("../src/server/projects.mjs", import.meta.url).href}";
    import { addItem, item } from "${new URL("../src/server/items.mjs", import.meta.url).href}";
    const [dir, text, key] = process.argv.slice(1), db = openWorkspace(dir), folder = dir + "/updates";
    const source = { feed: "https://example.invalid/feed", downloads: "https://example.invalid/", keys: { a: key } };
    const seen = [];
    const updates = updater({ source, folder, version: "1.0.0", arch: "x64", install: { kind: "AppImage" },
      request: async url => { seen.push(url); return new Response(text); } });
    const project = createProject(db, "Garten");
    await updates.automatic();
    assert.match(updates.state().error, /Speicherplatz/);
    assert.deepEqual(seen, [source.feed]);
    assert.ok(!fs.readdirSync(folder).some(name => name.endsWith(".teil")));
    const note = addItem(db, project.id, { title: "Notiz", body: "Erhalten" });
    db.close();
    const reopened = openWorkspace(dir);
    assert.equal(item(reopened, note.id).body, "Erhalten");
    reopened.close();`;
  const child = spawnSync("unshare", ["-Urm", "sh", "-c",
    'mount -t tmpfs -o size=12m tmpfs "$1" && exec "$2" --input-type=module -e "$3" "$1/data" "$4" "$5"',
    "sh", temp, process.execPath, script, release, own.text], { env: { ...process.env, ASTWERK_ENV: "test" }, timeout: 15000, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
});

test("an older packaged process accepts a complete signed skill update only after installation", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-updated-board-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = { dir }, folder = path.join(dir, "updates"), file = path.join(dir, "verbindungen/skills.bundle");
  const source = { feed: "https://example.org/stable.json", downloads: "https://example.org/downloads/", keys: { a: own.text } };
  const skills = packageCatalog(db, { version: "1.0.0", keys: source.keys });
  const first = skills();
  assert.equal(first, skillCatalog());
  const skillDigests = Object.fromEntries(BUNDLED_SKILLS.map(name => [name, loadBundledSkill(name).digest]));
  const release = { version: "1.1.0", packages: [], skillDigests };
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "version.json"), signed(release));
  const setup = version => updater({ source, version, folder, onInstalledRelease: (text, digests) => publishSkills(db, text, digests) });
  setup("1.0.0");
  assert.ok(!fs.existsSync(file));
  setup("1.1.0");
  const valid = fs.readFileSync(file), bundle = JSON.parse(valid);
  // Use the installer’s atomic replacement. In-place writes of equal length can share a timestamp on Windows.
  const replace = bytes => writeConnectionFile(db, "skills.bundle", bytes);
  bundle.files.astwerk = Buffer.from("unsigned text").toString("base64");
  fs.writeFileSync(file, JSON.stringify(bundle));
  assert.equal(skills(), first);
  replace(valid);
  const updated = skills();
  assert.notEqual(updated, first);
  assert.equal(updated.instructions, first.instructions);
  const newer = JSON.parse(valid), bytes = Buffer.concat([Buffer.from(newer.files.astwerk, "base64"), Buffer.from("\nNew installation.")]);
  newer.files.astwerk = bytes.toString("base64");
  const next = { ...release, version: "1.2.0", skillDigests: { ...skillDigests, astwerk: "sha256:" + createHash("sha256").update(bytes).digest("hex") } };
  newer.manifest = signed(next, ["a", foreign]);
  replace(JSON.stringify(newer));
  assert.equal(skills(), updated);
  newer.manifest = signed(next);
  replace(JSON.stringify(newer));
  assert.match(skills().instructions, /New installation/);
  replace(valid);
  assert.match(skills().instructions, /New installation/);
});
