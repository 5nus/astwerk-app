import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { listenRelay } from "../src/relay/server.mjs";
import { saveFile } from "../src/server/capture.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { zipEntries, zipRead } from "../src/server/zip.mjs";
import { plugin } from "../tools/chatgpt-plugin.mjs";
import { startInstance } from "../tools/instance.mjs";
import { pdf } from "./files.mjs";
import { chat, oauth, post, register } from "./relay-client.mjs";
import { textsOf } from "./answers.mjs";

const testDir = (t, beforeRemove) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-web-"));
  // Stop the desktop before removing files it can still write during shutdown.
  t.after(async () => {
    await beforeRemove?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};
async function setup(t, options = {}) {
  const relay = await listenRelay({ test: true, ...options });
  t.after(() => relay.close());
  const base = relay.base, client = await register(base);
  const start = () => post(base + "/device/start", {}).then((answer) => answer.json());
  const status = async (secret) => (await fetch(base + "/mcp", { headers: { authorization: "Bearer " + secret } })).status;
  return { base, client, start, status, flow: oauth(base, client) };
}
async function desktop(t, base, name, write, root = process.cwd()) {
  let app;
  const data = testDir(t, () => app?.stop());
  app = await startInstance(root, { data, relay: base });
  const ok = async (method, url, body) => {
    const result = await app.call(method, "/api" + url, body);
    assert.equal(result.status, 200, JSON.stringify(result.body).slice(0, 200));
    return result.body;
  };
  const { id } = await ok("POST", "/projects", { name });
  const hidden = await ok("POST", "/projects", { name: "Never shared" });
  const access = { projects: [id], write };
  const pair = () => ok("POST", "/connect/web", { access });
  const restart = async () => { await app.stop(); app = await startInstance(root, { data, relay: base }); };
  const until = async (status) => {
    for (let n = 0; n < 180; n++) {
      if ((await ok("GET", "/connect")).browser.status === status) return;
      await sleep(30);
    }
    assert.fail("Expected " + status);
  };
  return { name, id, pair, ok, until, data, get base() { return app.base; }, hidden: hidden.id, restart, stop: () => app.stop(), access };
}

test("B140 · One ChatGPT client id, two simultaneous workspaces, identical MCP ids and separate permissions", async (t) => {
  const file = path.join(testDir(t), "relay.db");
  const { base, client, status } = await setup(t, { file });
  const [a, b] = await Promise.all([desktop(t, base, "Workspace One", false), desktop(t, base, "Workspace Two", true)]);
  const [first, second] = await Promise.all([a.pair(), b.pair()]);
  const [alice, bob] = await Promise.all([oauth(base, client).authorize(first.code), oauth(base, client).authorize(second.code)]);
  const [one, two] = await Promise.all([chat(t, base, alice.access_token), chat(t, base, bob.access_token)]);
  const calls = await Promise.all([one.list(), two.list(), one.list(), two.list()]);
  assert.deepEqual(calls.map((list) => list.map(({ name, access }) => [name, access])), [[[a.name, "read"]], [[b.name, "write"]], [[a.name, "read"]], [[b.name, "write"]]]);
  const reader = await one.tools(), writer = await two.tools();
  assert.ok(!reader.includes("add_items") && writer.includes("add_items"));
  for (const name of ["create_project", "manage_project"]) assert.ok(!writer.includes(name), name);
  assert.ok((await two.call("history_versions", { project: b.id })).isError);
  const add = (project) => ({ project, items: [{ kind: "note", title: "Written by ChatGPT", parent: null }] });
  await assert.rejects(() => one.call("add_items", add(a.id)), /Unbekanntes Werkzeug/);
  assert.ok((await two.call("add_items", add(b.hidden))).isError);
  const [topic] = await two.use("add_items", { project: b.id, items: [{ kind: "topic", title: "Test" }] });
  const deniedPath = await two.call("save_files", { project: b.id, parent: topic.id, files: [{ path: path.join(b.data, "verbindungen/chatgpt-web.device") }] });
  assert.equal(deniedPath.isError, true);
  assert.match(deniedPath.content[0].text, /Ungültige Eingabe/);
  const [note] = await two.use("add_items", add(b.id));
  assert.ok(note.id);
  assert.ok((await b.ok("GET", "/projects/" + b.id)).items.some(({ id }) => id === note.id));
  await b.ok("PATCH", "/connect/grants/chatgpt-web", { ...b.access, write: false });
  assert.equal((await two.list())[0].access, "read");
  await assert.rejects(() => two.call("add_items", add(b.id)), /Unbekanntes Werkzeug/);
  const { rev } = await a.ok("GET", "/projects/" + a.id + "/rev");
  await a.ok("PATCH", "/projects/" + a.id, { aiAccess: "none", expected_revision: rev });
  assert.deepEqual(await one.list(), []);
  const state = await b.ok("GET", "/connect");
  assert.ok(state.grants.find(({ app }) => app === "chatgpt-web").used);
  const device = path.join(b.data, "verbindungen/chatgpt-web.device"), { secret } = JSON.parse(fs.readFileSync(device));
  if (process.platform !== "win32") assert.equal(fs.statSync(device).mode & 0o077, 0);
  assert.ok(!JSON.stringify(state).includes(secret));
  for (const text of [secret, first.code, second.code, alice.access_token, bob.refresh_token, a.name, b.name, "Written by ChatGPT"])
    assert.ok(!fs.readFileSync(file).includes(text));
  await a.ok("DELETE", "/connect/grants/chatgpt-web");
  assert.equal(await status(alice.access_token), 401);
  assert.equal((await two.list())[0].name, b.name);
  await b.restart();
  await b.until("connected");
  assert.equal((await two.list())[0].name, b.name);
  await b.ok("DELETE", "/connect/grants/chatgpt-web");
  assert.ok(!fs.existsSync(device));
  assert.equal(await status(bob.access_token), 401);
});

test("Discovery, OAuth redirect, state, browser binding, PKCE, audience and code lifetime", async (t) => {
  let time = Date.now();
  const { base, client, start, status, flow } = await setup(t, { now: () => time });
  const denied = async (promise, code) => assert.equal((await promise).status, code);
  await denied(post(base + "/register", { redirect_uris: ["https://chatgpt.com.evil.example/redirect"] }), 400);
  await denied(fetch(base + "/api/projects"), 404);
  await denied(fetch(base + "/mcp", { headers: { origin: "https://example.com" } }), 403);
  for (const [param, value] of [["redirect_uri", "https://example.com"], ["resource", base], ["code_challenge_method", "plain"], ["scope", "astwerk:admin"]]) {
    const bad = new URL(flow.url);
    bad.searchParams.set(param, value);
    await denied(fetch(bad), 400);
  }
  await denied(fetch(flow.url + "&state=other"), 400);
  const a = await start(), b = await start();
  assert.equal(await status(a.secret), 401);
  const approve = await flow.begin();
  await denied(approve(a.code, "approve", { cookie: "other=unrelated" }), 403);
  await denied(approve(a.code, "approve", { origin: "https://example.com" }), 403);
  await denied(approve("not a code"), 400);
  const location = (await approve(a.code)).headers.get("location");
  const ticket = flow.callback(location);
  assert.ok(!location.includes(a.code) && !location.includes(a.secret));
  await denied(approve(b.code), 403);
  await denied((await flow.begin())(a.code), 400);
  await denied(flow.exchange(ticket, { code_verifier: "a".repeat(43) }), 400);
  await denied(flow.exchange(ticket, { resource: base + "/api" }), 400);
  await denied(flow.exchange(ticket, { client_id: await register(base) }), 400);
  await denied(flow.exchange(ticket), 200);
  await denied(flow.exchange(ticket), 400);
  const cancelled = await (await flow.begin())("", "cancel");
  const back = new URL(cancelled.headers.get("location"));
  assert.equal(back.searchParams.get("error"), "access_denied");
  assert.equal(back.searchParams.get("iss"), base);
  assert.equal(back.searchParams.get("state"), new URL(flow.url).searchParams.get("state"));
  const c = oauth(base, client), fresh = await start();
  const short = c.callback((await (await c.begin())(fresh.code)).headers.get("location"));
  time += 60_001;
  await denied(c.exchange(short), 400);
  time += 300_001;
  await denied((await c.begin())(b.code), 400);
  await denied(post(base + "/device/poll", {}, b.secret), 401);
});

test("Rotating the ChatGPT token narrows access. Reuse invalidates only its family, including the desktop link", async (t) => {
  let time = Date.now();
  const { base, client, start, status, flow } = await setup(t, { now: () => time });
  const device = await desktop(t, base, "One", true);
  const a = await flow.authorize((await device.pair()).code), b = await oauth(base, client).authorize((await start()).code);
  assert.equal((await post(base + "/device/poll", {}, a.access_token)).status, 401);
  assert.equal(await status(a.refresh_token), 401);
  time += 901_000;
  assert.equal(await status(a.access_token), 401);
  const renewed = await (await flow.refresh(a.refresh_token, { scope: "astwerk:read" })).json();
  assert.equal(renewed.scope, "astwerk:read");
  assert.notEqual(renewed.refresh_token, a.refresh_token);
  const read = await chat(t, base, renewed.access_token);
  assert.equal((await read.list())[0].access, "read");
  assert.ok(!(await read.tools()).includes("add_items"));
  assert.equal((await flow.refresh(renewed.refresh_token, { scope: "astwerk:read astwerk:write" })).status, 400);
  assert.equal((await flow.refresh(a.refresh_token)).status, 400);
  assert.equal(await status(renewed.access_token), 401);
  await device.until("revoked");
  assert.deepEqual((await device.ok("GET", "/connect")).grants, []);
  const other = await (await flow.refresh(b.refresh_token)).json();
  assert.equal(await status(other.access_token), 405);
  assert.equal((await flow.revoke(other.refresh_token)).status, 200);
  assert.equal(await status(other.access_token), 401);
});

test("M01.11: a reply belongs to the polled device and request once. A timed-out call never runs on reconnect", async (t) => {
  const { base, client, start } = await setup(t, { pollMs: 200, callMs: 400 });
  const [a, b] = await Promise.all([start(), start()]);
  const { access_token } = await oauth(base, client).authorize(a.code);
  await oauth(base, client).authorize(b.code);
  const mcp = { jsonrpc: "2.0", method: "tools/list", id: 8 };
  const poll = () => post(base + "/device/poll", { active: true }, a.secret).then((response) => response.json());
  const send = () => post(base + "/mcp", mcp, access_token);
  const [first, call] = [poll(), send()];
  const { request } = await first;
  assert.deepEqual(request.body, mcp);
  assert.ok(!JSON.stringify(request).includes(access_token));
  const reply = (device, id) => post(base + "/device/reply", { id, status: 200, text: "{}" }, device.secret);
  assert.equal((await reply(b, request.id)).status, 404);
  assert.equal((await reply(a, mcp.id)).status, 404);
  assert.equal((await reply(a, request.id)).status, 204);
  assert.equal((await call).status, 200);
  assert.equal((await reply(a, request.id)).status, 404);
  assert.equal((await send()).status, 504);
  assert.equal((await poll()).request, undefined);
  assert.equal((await post(base + "/device/revoke", {}, a.secret)).status, 204);
  assert.equal((await send()).status, 401);
});

test("each ChatGPT conversation gets the working standard once, and the person's rules again when they change", async (t) => {
  const { base, flow } = await setup(t), app = await desktop(t, base, "Garden", true), { code } = await app.pair();
  const { call } = await chat(t, base, (await flow.authorize(code)).access_token), rules = `/projects/${app.id}/context/rules`;
  const set = async (text) => app.ok("PUT", rules, { body: text, expected_revision: (await app.ok("GET", rules)).revision });
  /** What an answer brings along beside its result. */
  const told = async (conversation, name, args) => {
    const { content, isError } = await call(name, args, conversation), [, ...more] = textsOf(content);
    assert.ok(!isError);
    return more.map((text) => (text.includes("<astwerk-skill>") ? "standard" : /<astwerk-rules>\n(.*)\n/.exec(text)?.[1] ?? text));
  };
  await set("Write in English.");
  const note = (title) => [{ kind: "note", title, body: "The soil in the front bed is dry.", parent: null }], save = (conversation, title) => told(conversation, "add_items", { project: app.id, items: note(title) });
  assert.deepEqual(await told("one", "list_projects"), ["standard"]);
  assert.deepEqual(await save("one", "Front bed"), ["Write in English."]);
  assert.deepEqual(await save("one", "Rear bed"), []);
  assert.deepEqual(await save("two", "Hedge"), ["standard", "Write in English."]);
  assert.deepEqual(await save("one", "Lawn"), [], "another conversation in between changes nothing");
  await set("Write in German.");
  assert.deepEqual([await save("two", "Pond"), await save("two", "Shed")], [["Write in German."], []]);
});

test("an oversized relay reply consumes neither first guidance nor removal notices", async t => {
  const { base, flow } = await setup(t), app = await desktop(t, base, "Garden", true), { code } = await app.pair();
  const { call } = await chat(t, base, (await flow.authorize(code)).access_token), project = app.id, url = "/projects/" + project;
  const db = openWorkspace(app.data);
  try {
    saveFile(db, project, { name: "Test.txt", bytes: Buffer.alloc(28 * 1024 * 1024, 65), mime: "text/plain", parent: null }, { limit: 30 * 1024 * 1024 });
  } finally { db.close(); }
  const set = async (body, vision) => {
    const rev = async () => (await app.ok("GET", url + "/rev")).rev;
    await app.ok("PUT", url + "/context/rules", { expected_revision: await rev(), body });
    await app.ok("PUT", url + "/context/vision", { expected_revision: await rev(), vision, confirmed: true });
  };
  const page = async (session, view = "tree") => (await call("inspect_project", { project, view }, session)).content[0].text;
  const refused = session => assert.rejects(page(session, "export"), /413|too_large/);
  const once = async (session, patterns) => {
    const replies = await Promise.all([page(session), page(session)]);
    for (const match of patterns) assert.equal(replies.filter(text => match.test(text)).length, 1, session + " " + match);
  };
  await set("ProjectRule123", "ProjectVision123");
  const first = [/ProjectRule123/, /ProjectVision123/, /astwerk-writing /];
  await Promise.all([refused("a"), once("b", first)]);
  await once("a", first);
  await set("", "");
  const removed = [/has removed the vision/, /has removed the working rules/];
  await Promise.all([refused("b"), once("a", removed)]);
  await once("b", removed);
});

test("A relay restart resumes a permitted device. A closed desktop takes no jobs and no data waits for it", async (t) => {
  const file = path.join(testDir(t), "relay.db");
  let relay = await listenRelay({ test: true, file });
  const { base } = relay, port = Number(new URL(base).port);
  const device = await desktop(t, base, "Resume", true), flow = oauth(base, await register(base));
  const { access_token } = await flow.authorize((await device.pair()).code);
  await device.until("connected");
  await relay.close();
  await device.until("offline");
  assert.ok((await device.ok("GET", "/projects")).some(({ name }) => name === "Resume"));
  relay = await listenRelay({ test: true, file, port });
  t.after(() => relay.close());
  await device.until("connected");
  const app = await chat(t, base, access_token);
  assert.equal((await app.list())[0].name, "Resume");
  await device.stop();
  await sleep(1700);
  const body = { jsonrpc: "2.0", method: "tools/call", id: 1, params: { name: "add_items", arguments: { project: device.id, items: [{ kind: "note", title: "Not queued" }] } } };
  assert.equal((await post(base + "/mcp", body, access_token)).status, 503);
  await device.restart();
  await device.until("connected");
  assert.ok(!(await device.ok("GET", "/projects/" + device.id)).items.some(({ title }) => title === "Not queued"));
});

test("No public URL by default. Local endpoints and a browser-supplied server cannot turn on a connection", async (t) => {
  await assert.rejects(() => listenRelay({ origin: "http://example.test", file: ":memory:" }), /HTTPS/);
  const local = await startInstance(process.cwd(), { relay: "http://example.test" });
  t.after(() => local.stop());
  assert.equal((await local.call("GET", "/api/connect")).body.publicUrl, null);
  const request = await local.call("POST", "/api/connect/web", { origin: "https://example.test", access: { write: true, projects: null } });
  assert.equal(request.status, 503);
  assert.deepEqual((await local.call("GET", "/api/connect")).body.grants, []);
});

test("Abandoning a pairing leaves no grant or credential. A still-open code after a restart cannot wake the new app", async (t) => {
  const { base, client } = await setup(t);
  const device = await desktop(t, base, "Interrupt", false);
  const pending = await device.pair();
  const waiting = await device.ok("GET", "/connect");
  assert.ok(waiting.browser.pending);
  assert.ok(!JSON.stringify(waiting).includes(pending.code));
  assert.deepEqual(waiting.grants, []);
  await device.restart();
  assert.equal((await device.ok("GET", "/connect")).browser.status, "idle");
  assert.ok(!fs.existsSync(path.join(device.data, "verbindungen/chatgpt-web.device")));
  const orphan = await oauth(base, client).authorize(pending.code);
  const replacement = await oauth(base, client).authorize((await device.pair()).code);
  await device.until("connected");
  assert.equal((await (await chat(t, base, replacement.access_token)).list())[0].name, device.name);
  await sleep(1600);
  assert.equal((await post(base + "/mcp", { jsonrpc: "2.0", method: "tools/list", id: 1 }, orphan.access_token)).status, 503);
});

test("One public endpoint dispatches simultaneous calls to 24 different links without a user id in the URL", async (t) => {
  const { base, client, start } = await setup(t);
  const links = await Promise.all(Array.from({ length: 24 }, async () => {
    const { code, secret } = await start();
    return { secret, ...await oauth(base, client).authorize(code) };
  }));
  const requests = links.map(({ access_token }, index) => post(base + "/mcp",
    { jsonrpc: "2.0", method: "tools/call", id: 1, params: { name: "get_item", arguments: { id: index + 1 } } }, access_token));
  await Promise.all(links.map(async ({ secret }, index) => {
    const { request } = await (await post(base + "/device/poll", { active: true }, secret)).json();
    assert.equal(request.body.params.arguments.id, index + 1);
    const answer = { jsonrpc: "2.0", id: 1, result: { index } };
    assert.equal((await post(base + "/device/reply", { id: request.id, status: 200, text: JSON.stringify(answer) }, secret)).status, 204);
    assert.deepEqual(await (await requests[index]).json(), answer);
  }));
});

test("The HTTPS service pins its advertised address, cookie and OAuth client to the configured host", async (t) => {
  const origin = "https://connect.example.org", file = path.join(testDir(t), "service.db");
  const relay = await listenRelay({ origin, file });
  t.after(() => relay.close());
  function throughProxy(path, body) {
    return new Promise((resolve, reject) => {
      const req = http.request(relay.base + path, { method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", host: "connect.example.org", "x-forwarded-host": "unused.example" } }, (res) => {
        let text = "";
        res.on("data", (chunk) => { text += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on("error", reject);
      req.end(body && JSON.stringify(body));
    });
  }
  assert.equal((await fetch(relay.base + "/.well-known/oauth-authorization-server")).status, 403);
  const metadata = JSON.parse((await throughProxy("/.well-known/oauth-authorization-server")).text);
  assert.equal(metadata.issuer, origin);
  assert.throws(() => plugin("https://user:secret@example.org"), /HTTPS/);
  const bytes = plugin(origin), entries = zipEntries(bytes);
  assert.deepEqual([...entries.keys()], ["plugin.json", "mcp.json", "assets/astwerk.png"]);
  const json = (file) => JSON.parse(zipRead(bytes, entries, file));
  const manifest = json("plugin.json");
  assert.equal(manifest.name, "astwerk");
  const { shortDescription } = manifest.extensions["com.openai"].interface;
  assert.match(shortDescription, /^[^\r\n]{1,30}$/);
  const remote = json("mcp.json").mcpServers.astwerk, auth = remote.extensions["com.openai"].auth;
  assert.equal(remote.type, "streamable-http");
  assert.equal(remote.url, JSON.parse((await throughProxy("/.well-known/oauth-protected-resource/mcp")).text).resource);
  assert.deepEqual(auth.client, { mode: "dcr" });
  assert.equal(auth.type, "oauth");
  assert.equal(auth.resource, remote.url);
  assert.deepEqual([...auth.baseScopes, ...auth.defaultScopes], metadata.scopes_supported);
  assert.equal(auth.authorizationUrl, metadata.authorization_endpoint);
  assert.equal(auth.tokenUrl, metadata.token_endpoint);
  assert.equal(auth.registrationUrl, metadata.registration_endpoint);
  const registered = await throughProxy("/register", { redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] });
  const url = oauth(origin, JSON.parse(registered.text).client_id).url;
  const { headers, status } = await throughProxy(url.slice(origin.length));
  assert.equal(status, 200);
  assert.match(headers["set-cookie"][0], /^__Host-.*HttpOnly.*SameSite=Lax.*Secure/);
  assert.equal(headers["cache-control"], "no-store");
  assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
});

test("N13: a copied desktop cannot poll or revoke the original browser connection", async t => {
  const { base, client } = await setup(t);
  const original = await desktop(t, base, "Original", true);
  const { access_token } = await oauth(base, client).authorize((await original.pair()).code);
  await original.until("connected");
  let copy;
  const data = testDir(t, () => copy?.stop()), incomplete = testDir(t);
  openWorkspace(data).close();
  for (const dir of [incomplete, data])
    fs.cpSync(path.join(original.data, "verbindungen"), path.join(dir, "verbindungen"), { recursive: true });
  assert.throws(() => openWorkspace(incomplete).close(), e => e.status === 409 && e.details?.recovery === "backup");
  assert.equal(fs.existsSync(path.join(incomplete, "astwerk.db")), false);
  copy = await startInstance(process.cwd(), { data, relay: base });
  assert.equal((await copy.call("GET", "/api/connect")).body.browser.status, "inactive");
  assert.equal((await copy.call("DELETE", "/api/connect/grants/chatgpt-web")).status, 200);
  assert.equal((await (await chat(t, base, access_token)).list())[0].name, "Original");
});

test("N13: all 24 writes reach only the original after copying a closed test workspace", async t => {
  const { base, client } = await setup(t);
  const original = await desktop(t, base, "Original", true);
  const { access_token } = await oauth(base, client).authorize((await original.pair()).code);
  await original.until("connected");
  await original.stop();
  let copy;
  const data = testDir(t, () => copy?.stop());
  fs.cpSync(original.data, data, { recursive: true });
  copy = await startInstance(process.cwd(), { data, relay: base });
  await original.restart();
  await original.until("connected");
  assert.equal((await copy.call("GET", "/api/connect")).body.browser.status, "inactive");
  const remote = await chat(t, base, access_token);
  const titles = Array.from({ length: 24 }, (_, i) => "Synthetic " + i);
  for (const title of titles) {
    const [item] = await remote.use("add_items", { project: original.id, items: [{ parent: null, title }] });
    assert.equal(item.title, title);
  }
  assert.deepEqual((await original.ok("GET", "/projects/" + original.id)).items.map(item => item.title), titles);
  assert.deepEqual((await copy.call("GET", "/api/projects/" + original.id)).body.items, []);
  assert.equal((await copy.call("GET", "/api/connect")).body.browser.status, "inactive");
  assert.equal((await copy.call("DELETE", "/api/connect/grants/chatgpt-web")).status, 200);
  assert.equal((await remote.list())[0].name, "Original");
});

test("F03: a lost reader during a paired read leaves the desktop responsive and the next PDF readable", async t => {
  // Interrupt only a synthetic reader in a private copy. No external service,
  // installed application or hostile document is needed for either control.
  const root = testDir(t), sent = path.join(root, "sent"), release = path.join(root, "release");
  for (const dir of ["src", "bin", "skills", "package.json"]) fs.cpSync(dir, path.join(root, dir), { recursive: true });
  fs.symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
  const reader = path.join(root, "src/server/reader.mjs"), worker = path.join(root, "src/server/reader-process.mjs");
  const original = fs.readFileSync(worker);
  fs.writeFileSync(reader, fs.readFileSync(reader, "utf8").replace("reader.child.send(task,", 'fs.writeFileSync(' + JSON.stringify(sent) + ', "1"); reader.child.send(task,'));
  fs.writeFileSync(worker, `import fs from "node:fs";
    process.once("message", () => {
      const stop = setTimeout(() => process.exit(2), 5000);
      setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) process.exit(17); }, 10);
    });`);
  const { base, flow } = await setup(t), device = await desktop(t, base, "Paired PDF", false, root);
  const upload = async project => {
    const response = await fetch(device.base + "/api/projects/" + project + "/files?name=paper.pdf",
      { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf(["Read the synthetic paper"]) });
    assert.equal(response.status, 200);
    return (await response.json())[0].id;
  };
  const id = await upload(device.id), other = await upload(device.hidden);
  const session = await flow.authorize((await device.pair()).code), browser = await chat(t, base, session.access_token);
  const denied = await browser.call("read_files", { ids: [other] });
  assert.equal(denied.isError, true);
  assert.ok(!fs.existsSync(sent));
  const pending = browser.call("read_files", { ids: [id] });
  try {
    for (let n = 0; n < 300 && !fs.existsSync(sent); n++) await sleep(10);
    assert.ok(fs.existsSync(sent), "a paired call must reach the isolated reader");
    const board = await device.ok("GET", "/projects/" + device.id);
    assert.equal(board.project.name, "Paired PDF");
  } finally { fs.writeFileSync(release, "1"); }
  const interrupted = await pending;
  assert.equal(interrupted.isError, true);
  assert.doesNotMatch(JSON.stringify(interrupted), /Read the synthetic paper/);
  fs.writeFileSync(worker, original);
  const result = await browser.call("read_files", { ids: [id] });
  assert.ok(!result.isError, result.content[0].text);
  assert.match(JSON.stringify(result.content), /Read the synthetic paper/);
});

test("M01.10: five invalid entries close a pairing form and a fresh form remains usable", async t => {
  const { flow, start } = await setup(t);
  const valid = await start(), confirm = await flow.begin();
  for (let n = 1; n < 5; n++) assert.equal((await confirm("not a code")).status, 400);
  const exhausted = await confirm("not a code");
  assert.equal(new URL(exhausted.headers.get("location")).searchParams.get("error"), "access_denied");
  assert.equal((await confirm(valid.code)).status, 403);
  const next = await flow.authorize(valid.code);
  assert.ok(next.access_token);
});
