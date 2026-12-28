// Desktop-only permission controls. Every stand-in and file lives under the fixture.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { connector } from "../src/server/connect.mjs";
import { allow, change, grantOf, grants, prepareGrant, revoke, trace } from "../src/server/connections.mjs";
import { readLocalFile } from "../src/server/file-input.mjs";
import { createProject } from "../src/server/projects.mjs";
import { VERSION } from "../src/server/version.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";

process.env.ASTWERK_ENV = "test";
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-access-"));
  const db = openWorkspace(path.join(home, "data")), { id } = createProject(db, "Garden");
  t.after(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const apps = connector(db, { options: { home, env: { PATH: home }, platform: "linux" }, sandbox: home, start: { command: "fixture", args: [] } });
  const read = (file, roots = [home]) => readLocalFile(file, { roots, closed: db.dir });
  return { home, db, id, apps, read, folder: path.join(db.dir, "verbindungen") };
}
const readonly = { write: false, projects: null }, full = { write: true, history: true, projects: null };

test("R06/R07: actual case-insensitive aliases stay closed through stdio and on startup", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-fold-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const probe = path.join(root, "Probe");
  fs.mkdirSync(probe);
  const run = (command, args) => spawnSync(command, args, { timeout: 20000, encoding: "utf8" });
  let result;
  if (fs.existsSync(path.join(root, "PROBE"))) result = run(process.execPath, ["test/casefold.mjs", root]);
  else {
    if (process.platform !== "linux") return t.skip("no case-insensitive volume");
    const script = `mount -t tmpfs -o size=32m,casefold tmpfs "$1" && mkdir "$1/Users" && chattr +F "$1/Users" || exit 77
      exec "$2" test/casefold.mjs "$1/Users"`;
    result = run("unshare", ["--user", "--map-root-user", "--mount", "--net", "sh", "-c", script, "casefold", root, process.execPath]);
    if (result.status === 77 || result.error?.code === "ENOENT" || /^unshare:/.test(result.stderr)) return t.skip("no private casefold tmpfs");
  }
  assert.equal(result.status, 0, result.stderr);
});

test("R06/R07: a more specific file root or alias never opens hidden application folders", t => {
  const { home, read } = setup(t);
  for (const [i, name] of [".config", ".ssh", "Library", "library", "AppData", "APPDATA", "Astwerk Desktop", "ASTWERK DESKTOP"].entries()) {
    const dir = path.join(home, name, "Nested"), file = path.join(dir, "info.txt");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, "private");
    const link = path.join(home, "Alias-" + i);
    fs.symlinkSync(dir, link, "dir");
    for (const candidate of [file, path.join(link, "info.txt")]) {
      for (const roots of [[dir], [dir, home], [home, dir]])
        assert.throws(() => read(candidate, roots), { status: 403 }, name);
    }
  }
  for (const name of ["LibraryNotes.txt", "Astwerk Desktop.txt"]) {
    const ordinary = path.join(home, name);
    fs.writeFileSync(ordinary, "ordinary");
    assert.equal(read(ordinary).toString(), "ordinary");
  }
});

test("R10: distinguish denied path resolution, invalid and missing files", t => {
  const { home, read } = setup(t), file = path.join(home, "visible");
  fs.writeFileSync(file, "ordinary");
  const real = fs.realpathSync.native;
  const mock = t.mock.method(fs.realpathSync, "native", (target, ...args) => {
    if (target === file) throw Object.assign(new Error("denied"), { code: "EACCES" });
    return real(target, ...args);
  });
  assert.throws(() => read(file), { status: 403 });
  mock.mock.restore();
  assert.throws(() => read(path.join(home, "absent")), { status: 404 });
  for (const input of [null, {}, "relative", file + "\0", ...(process.platform === "win32" ? [] : [path.join(home, "a".repeat(4097))])]) assert.throws(() => read(input), { status: 400 });
  assert.equal(read(file).toString(), "ordinary");
});

test("R13: a parent changed during a read invalidates the result even if the file handle is unchanged", { skip: process.platform === "win32" }, t => {
  const { home, read } = setup(t), root = path.join(home, "public"), hidden = path.join(home, ".private");
  const file = path.join(root, "note.txt"), moved = path.join(home, "moved");
  for (const folder of [root, hidden]) fs.mkdirSync(folder);
  fs.writeFileSync(file, "ok");
  fs.writeFileSync(path.join(hidden, "note.txt"), "hidden");
  const original = fs.readSync;
  let changed = false;
  const mock = t.mock.method(fs, "readSync", (...args) => {
    const bytes = original(...args);
    if (!changed) {
      changed = true;
      fs.renameSync(root, moved);
      fs.symlinkSync(hidden, root, "dir");
    }
    return bytes;
  });
  try { assert.throws(() => read(file), { status: 403 }); } finally { mock.mock.restore(); }
  assert.ok(changed);
  assert.throws(() => read(file), { status: 403 });
  assert.equal(read(path.join(moved, "note.txt")).toString(), "ok");
});

test("R06/R10: substituted permissions and tracing paths are never followed", t => {
  const { home, db, folder } = setup(t), foreign = path.join(home, "unrelated");
  allow(db, "cursor", readonly);
  const grant = path.join(folder, "cursor.json"), old = fs.readFileSync(grant);
  fs.writeFileSync(foreign, JSON.stringify(full));
  const unchanged = new Date(Date.now() - 86400000);
  fs.utimesSync(foreign, unchanged, unchanged);
  fs.unlinkSync(grant);
  fs.symlinkSync(foreign, grant);
  assert.throws(grantOf(db, "cursor"), { status: 403 });
  fs.unlinkSync(grant);
  fs.writeFileSync(grant, old);
  fs.symlinkSync(foreign, grant + ".neu");
  fs.symlinkSync(foreign, path.join(folder, "cursor.start"));
  const stat = fs.statSync(foreign);
  change(db, "cursor", full);
  trace(db, "cursor", "start");
  assert.equal(fs.readFileSync(foreign, "utf8"), JSON.stringify(full));
  assert.equal(fs.statSync(foreign).mtimeMs, stat.mtimeMs);
  assert.ok(grantOf(db, "cursor")().writes);
});

test("R06/R09: substituting the entire grants directory cannot redirect reads, writes or a revocation", t => {
  const { db, home, folder } = setup(t), other = path.join(home, "other");
  fs.mkdirSync(other);
  const file = path.join(other, "cursor.json");
  fs.writeFileSync(file, JSON.stringify(full));
  fs.symlinkSync(other, folder, "dir");
  assert.throws(grantOf(db, "cursor"), { status: 403 });
  assert.throws(() => allow(db, "cursor", readonly), { status: 403 });
  assert.throws(() => revoke(db, "cursor"), { status: 403 });
  assert.deepEqual(grants(db), []);
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(full));
});

for (const action of ["stage", "trace", "revoke"]) test("R09/R13: pin the connection folder during " + action,
  { skip: process.platform !== "linux" }, t => {
    const { db, home, folder } = setup(t), moved = path.join(home, "previous"), other = path.join(home, "different");
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, "cursor.json"), "untouched");
    allow(db, "cursor", readonly);
    let swapped = false;
    for (const op of action === "revoke" ? ["unlinkSync", "rmSync"] : ["openSync"]) {
      const original = fs[op];
      t.mock.method(fs, op, (file, ...args) => {
        const name = path.basename(file);
        const match = action === "stage" ? name.endsWith(".neu") : name === (action === "trace" ? "cursor.start" : "cursor.json");
        if (!swapped && match) {
          swapped = true;
          fs.renameSync(folder, moved);
          fs.symlinkSync(other, folder, "dir");
        }
        return original(file, ...args);
      });
    }
    try {
      if (action === "stage") assert.throws(() => change(db, "cursor", full), error => [403, 409].includes(error.status));
      if (action === "trace") trace(db, "cursor", "start");
      if (action === "revoke") assert.throws(() => revoke(db, "cursor"), error => [403, 409].includes(error.status));
    } finally { t.mock.restoreAll(); }
    assert.ok(swapped);
    assert.deepEqual(fs.readdirSync(other), ["cursor.json"]);
    assert.equal(fs.readFileSync(path.join(other, "cursor.json"), "utf8"), "untouched");
    if (action === "stage") assert.deepEqual(fs.readdirSync(moved), ["cursor.json"]);
  });

test("R09/R13: publishing a first grant never replaces a concurrently created grant", { skip: process.platform === "win32" }, t => {
  const { db, folder } = setup(t), file = path.join(folder, "cursor.json");
  let inserted = false;
  for (const op of ["linkSync", "renameSync"]) {
    const original = fs[op];
    t.mock.method(fs, op, (from, to) => {
      if (!inserted && path.basename(to) === "cursor.json") {
        inserted = true;
        fs.writeFileSync(file, JSON.stringify({ ...readonly, history: false }), { flag: "wx" });
      }
      return original(from, to);
    });
  }
  try { assert.throws(() => allow(db, "cursor", full), { status: 409 }); }
  finally { t.mock.restoreAll(); }
  assert.ok(inserted);
  assert.deepEqual(fs.readdirSync(folder), ["cursor.json"]);
  assert.equal(grantOf(db, "cursor")().writes, false);
});

test("R08/R09: a failing remove restores only an unchanged configuration, a successful no-op never widens rights", { skip: process.platform === "win32" }, async t => {
  const { home, db, apps } = setup(t), file = path.join(home, ".claude.json");
  const old = '{"keep":1,"mcpServers":{"astwerk":{"command":"old","args":[]}}}';
  fs.writeFileSync(file, old);
  allow(db, "claude-code", readonly);
  const program = code => fs.writeFileSync(path.join(home, "claude"), "#!/bin/sh\n" + code + "\n", { mode: 0o700 });
  const attempt = () => apps.connect({ app: "claude-code", access: full });
  program(`echo '{"keep":1}' > "$HOME/.claude.json"
exit 1`);
  await assert.rejects(attempt(), { status: 502 });
  assert.equal(fs.readFileSync(file, "utf8"), old);
  program("exit 0");
  await assert.rejects(attempt(), { status: 502 });
  assert.equal(fs.readFileSync(file, "utf8"), old);
  assert.equal(grantOf(db, "claude-code")().writes, false);
});

test("R08: concurrent edits made by the removal step are not rolled back after an add failure", { skip: process.platform === "win32" }, async t => {
  const { home, apps } = setup(t), file = path.join(home, ".claude.json"), old = '{"keep":1,"mcpServers":{"astwerk":{"command":"old","args":[]}}}';
  fs.writeFileSync(file, old);
  fs.writeFileSync(path.join(home, "claude"), `#!/bin/sh
if [ "$2" = remove ]; then
  echo '{"keep":2}' > "$HOME/.claude.json"
  exit 0
fi
echo "private fixture" >&2
exit 1
`, { mode: 0o700 });
  await assert.rejects(apps.connect({ app: "claude-code", access: full }), error =>
    error.status === 502 && /Vorherige Fassung/.test(error.message) && !error.message.includes("private fixture"));
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { keep: 2 });
  const backup = fs.readdirSync(home).find(name => name.startsWith(".claude.json.vor-astwerk-"));
  assert.equal(fs.readFileSync(path.join(home, backup), "utf8"), old);
});

test("R08/R09: stop before add if removing one server lost other settings", { skip: process.platform === "win32" }, async t => {
  const { home, db, apps } = setup(t), file = path.join(home, ".claude.json");
  const old = '{"keep":1,"mcpServers":{"astwerk":{"command":"old","args":[]}}}';
  fs.writeFileSync(file, old);
  allow(db, "claude-code", readonly);
  fs.writeFileSync(path.join(home, "claude"), `#!/bin/sh
if [ "$2" = remove ]; then
  echo '{"new":2}' > "$HOME/.claude.json"
else
  echo add > "$HOME/called"
  echo '{"mcpServers":{"astwerk":{"command":"fixture","args":["--app","claude-code"]}}}' > "$HOME/.claude.json"
fi
`, { mode: 0o700 });
  await assert.rejects(apps.connect({ app: "claude-code", access: full }), error =>
    error.status === 502 && /Vorherige Fassung/.test(error.message));
  assert.equal(fs.existsSync(path.join(home, "called")), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { new: 2 });
  assert.equal(grantOf(db, "claude-code")().writes, false);
  const saved = fs.readdirSync(home).find(name => name.startsWith(".claude.json.vor-astwerk-"));
  assert.equal(fs.readFileSync(path.join(home, saved), "utf8"), old);
});

for (const [cli, app, target, kept, present, replaced] of [
  ["claude", "claude-code", ".claude.json", '{"keep":1}', '{"keep":1,"mcpServers":{"astwerk":{"command":"old","args":[]}}}',
    '{"mcpServers":{"astwerk":{"command":"fixture","args":["--app","claude-code"]}}}'],
  ["codex", "codex", ".codex/config.toml", 'keep = 1', 'keep = 1\n[mcp_servers.astwerk]\ncommand = "old"\nargs = []',
    '[mcp_servers.astwerk]\ncommand = "fixture"\nargs = ["--app","codex"]'],
]) {
  for (const fail of [true, false]) test("R08/R09: " + cli + (fail ? " restores the entry and reports the backup after a refused add" : " must not drop other settings on a successful add"), { skip: process.platform === "win32" }, async t => {
    const { db, home, apps } = setup(t), file = path.join(home, target);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, present);
    allow(db, app, readonly);
    fs.writeFileSync(path.join(home, cli), `#!/bin/sh
if [ "$2" = remove ]; then
  printf '%s' '${kept}' > "$HOME/${target}"
  exit 0
fi
${fail ? "echo fixture-secret >&2; exit 1" : `printf '%s' '${replaced}' > "$HOME/${target}"`}
`, { mode: 0o700 });
    await assert.rejects(apps.connect({ app, access: full }), error => {
      const backup = fs.readdirSync(path.dirname(file)).find(name => name.startsWith(path.basename(file) + ".vor-astwerk-"));
      assert.equal(fs.readFileSync(path.join(path.dirname(file), backup), "utf8"), present);
      return error.status === 502 && error.message.includes(file) && error.message.includes(backup) && !error.message.includes("fixture-secret");
    });
    assert.equal(fs.readFileSync(file, "utf8"), fail ? present : replaced);
    assert.equal(grantOf(db, app)().writes, false);
  });
}

test("R08/R10: the Codex TOML reader understands complete Unicode escapes and refuses unsupported spellings without echoing secrets", t => {
  const { home, apps } = setup(t), file = path.join(home, ".codex/config.toml");
  fs.mkdirSync(path.dirname(file));
  const check = () => apps.state().apps.find(app => app.id === "codex");
  fs.writeFileSync(file, '[mcp_servers.astwerk]\ncommand = "app\\U0001F600"\nargs = []\n');
  assert.equal(check().state, "anderer-stand");
  fs.writeFileSync(file, '[mcp_servers.astwerk]\ncommand = "private-fixture\\UFFFFFFFF"\nargs = []\n');
  assert.equal(check().state, "unlesbar");
  assert.doesNotMatch(check().problem, /private-fixture/);
});

for (const [label, extra] of [
  ["disabled", "enabled = false"],
  ["extra environment", '[mcp_servers.astwerk.env]\nUSER_SETTING = "keep"'],
  ["unrecognized arguments", 'args = ["--app", "codex", 3]'],
  ["duplicate escaped server", '[mcp_servers."\\u0061stwerk"]\ncommand = "other"'],
  ["duplicate command", 'command = "different"'],
  ["duplicate section", '[mcp_servers.astwerk]\ncommand = "other"'],
  ["invalid UTF-8", Buffer.from([35, 255])],
]) test("R08/R09: Codex keeps a customized or ambiguous entry on disconnect (" + label + ")", { skip: process.platform === "win32" }, async t => {
  const { db, apps, home } = setup(t), file = path.join(home, ".codex/config.toml");
  fs.mkdirSync(path.dirname(file));
  const args = label === "unrecognized arguments" ? "" : 'args = ["--app", "codex"]\n';
  const original = Buffer.concat([Buffer.from('[mcp_servers.astwerk]\ncommand = "fixture"\n' + args), Buffer.from(extra)]);
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(home, "codex"), '#!/bin/sh\n: > "$CODEX_HOME/config.toml"\n', { mode: 0o700 });
  allow(db, "codex", readonly);
  const state = apps.state().apps.find(app => app.id === "codex").state;
  await apps.disconnect("codex");
  assert.throws(grantOf(db, "codex"), { status: 403 });
  assert.deepEqual(fs.readFileSync(file), original);
  assert.notEqual(state, "verbunden");
});

test("R08/R09: Codex recognizes the complete scoped command with multiline arguments and an environment table", t => {
  const { home, db } = setup(t), file = path.join(home, ".codex/config.toml");
  fs.mkdirSync(path.dirname(file));
  const start = { command: "/bin/sh", args: ["-c", 'echo "[]";\nexit 0', "🚀"], env: { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" } };
  const apps = connector(db, { options: { home, env: { PATH: home }, platform: "linux" }, start });
  const state = () => apps.state().apps.find(app => app.id === "codex").state;
  const lines = ["keep = true", "[mcp_servers.astwerk]", 'command = "/bin/sh"', 'args = [', '  "-c",',
    '  "echo \\"[]\\";\\nexit 0",', '  "\\U0001F680", "--app", "codex",', ']', "",
    "[mcp_servers.astwerk.env]", 'ELECTRON_RUN_AS_NODE = "1"', 'ASTWERK_ENV = "production"', "[other]", 'value = "kept"'];
  allow(db, "codex", readonly);
  fs.writeFileSync(file, lines.join("\r\n"));
  assert.equal(state(), "verbunden");
  lines.splice(-2, 0, 'EXTRA_VAR = "mine"');
  fs.writeFileSync(file, lines.join("\r\n"));
  assert.notEqual(state(), "verbunden");
});

test("R08/R09: the packaged shell command round trips through a fresh Codex home", { skip: process.platform === "win32" }, async t => {
  const { home, db } = setup(t), file = path.join(home, ".codex/config.toml");
  const script = 'set -eu\n# separate protocol\nprintf "%s" "$1"\nexec "$@"';
  const start = { command: "/bin/sh", args: ["-c", script, "app", "mcp"], env: { ELECTRON_RUN_AS_NODE: "1" } };
  const apps = connector(db, { options: { home, env: { PATH: home }, platform: "linux" }, start });
  const settings = ['[mcp_servers.astwerk]', 'command = "/bin/sh"', 'args = ["-c", """', script + '""", "app", "mcp", "--app", "codex"]',
    "", "[mcp_servers.astwerk.env]", 'ELECTRON_RUN_AS_NODE = "1"'].join("\n");
  fs.writeFileSync(path.join(home, "codex"), '#!/bin/sh\nset -eu\ntest -d "$CODEX_HOME"\ncat > "$CODEX_HOME/config.toml" <<\'EOF\'\n' + settings + '\nEOF\n', { mode: 0o700 });
  await apps.connect({ app: "codex", access: readonly });
  const state = () => apps.state().apps.find(app => app.id === "codex").state;
  assert.equal(state(), "verbunden");
  fs.writeFileSync(file, settings.replace('exec "$@"', "exit 1"));
  assert.notEqual(state(), "verbunden");
  await assert.rejects(apps.test("codex"), { status: 409 });
});

test("a program from npm is found and finds its own Node, although an app started by the Finder knows few folders", { skip: process.platform === "win32" }, async t => {
  const { home, db } = setup(t), bin = version => path.join(home, ".nvm/versions/node", version, "bin");
  for (const version of ["v9.1.0", "v24.1.0"]) fs.mkdirSync(bin(version), { recursive: true });
  fs.symlinkSync("/bin/sh", path.join(bin("v24.1.0"), "fixture-node"));
  const program = (version, code) => fs.writeFileSync(path.join(bin(version), "codex"), "#!/usr/bin/env fixture-node\n" + code + "\n", { mode: 0o700 });
  program("v9.1.0", "exit 1");
  program("v24.1.0", 'cat > "$CODEX_HOME/config.toml" <<EOF\n[mcp_servers.astwerk]\ncommand = "/bin/sh"\nargs = ["mcp", "--app", "codex"]\nEOF');
  const apps = connector(db, { options: { home, env: { PATH: "" }, platform: "darwin" }, start: { command: "/bin/sh", args: ["mcp"], env: {} } });
  await apps.connect({ app: "codex", access: readonly });
  assert.equal(apps.state().apps.find(app => app.id === "codex").state, "verbunden");
});

const moving = "first command after an update";
for (const [change, allowed] of [["first start", true], ["running session", true], [moving, true], ["lost setting", false], ["changed server", false], ["lost server of a folder", false], ["lost folders after an update", false]]) test("R08/R09: Claude Code may save its own settings beside the entry, but loses none (" + change + ")", { skip: process.platform === "win32" }, async t => {
  const { home, db, apps } = setup(t), file = path.join(home, ".claude.json");
  const other = { other: { command: "kept" } }, projects = { "/garden": { allowedTools: [], mcpServers: other }, "/empty": { mcpServers: {} } };
  const first = { keep: true, bypassPermissionsModeAccepted: true, mcpServers: other, ...(change !== "first start" && { userID: "previous", numStartups: 4, projects, migrationVersion: change.includes("update") ? 14 : 15 }) };
  fs.writeFileSync(file, JSON.stringify(first));
  const initial = { firstStartTime: "2026-01-01", firstStartVersion: "1.2.3", machineID: "first", userID: "current",
    migrationVersion: 15, hasResetAutoModeOptInForDefaultOffer: true, seenNotifications: {}, numStartups: 5 };
  const next = { ...first, ...initial, mcpServers: { other: { command: change === "changed server" ? "changed" : "kept" }, astwerk: { type: "stdio", command: "fixture", args: ["--app", "claude-code"] } } };
  if (change === moving) delete next.bypassPermissionsModeAccepted; // now in ~/.claude/settings.json
  if (change === "lost setting") delete next.keep;
  if (change === "lost server of a folder") next.projects = { ...projects, "/garden": { allowedTools: [] } };
  if (change === "lost folders after an update") delete next.projects;
  fs.writeFileSync(path.join(home, "claude"), '#!/bin/sh\ncat > "$HOME/.claude.json" <<\'EOF\'\n' + JSON.stringify(next) + '\nEOF\n', { mode: 0o700 });
  const request = apps.connect({ app: "claude-code", access: readonly });
  if (allowed) {
    const { backup } = await request;
    assert.deepEqual(JSON.parse(fs.readFileSync(backup)), first);
    assert.equal(grantOf(db, "claude-code")().writes, false);
  } else {
    await assert.rejects(request, { status: 502 });
    assert.deepEqual(grants(db), []);
  }
});

test("R09: duplicate grant fields cannot broaden permissions, even with an escaped name", async t => {
  const { db, apps, folder } = setup(t), file = path.join(folder, "cursor.json");
  fs.mkdirSync(folder);
  fs.writeFileSync(file, '{"write":false,"\\u0077rite":true,"history":false,"projects":null}');
  assert.throws(grantOf(db, "cursor"), { status: 403 });
  assert.deepEqual(grants(db), []);
  const app = apps.state().apps.find(app => app.id === "cursor");
  assert.equal(app.state, "unlesbar");
  assert.equal(app.invalidGrant, true);
  await apps.disconnect("cursor", "unreadable");
  assert.ok(!fs.existsSync(file));
});

test("M03/R08: a local MCP probe needs a matching handshake and a valid tool list in order", async t => {
  const { db, home } = setup(t), options = { home, env: {}, platform: "linux" };
  const hello = { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", serverInfo: { name: "astwerk", version: VERSION } } };
  const tools = { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "list_projects", inputSchema: { type: "object" } }] } };
  const probe = async (replies, cancel = false) => {
    const script = `const replies = ${JSON.stringify(replies)};
      require('node:readline').createInterface({ input: process.stdin }).on("line", line => {
        if (JSON.parse(line).id && replies.length) process.stdout.write(JSON.stringify(replies.shift()) + "\\n");
        if (!replies.length) process.stdin.unref();
      });`;
    const apps = connector(db, { start: { command: process.execPath, args: ["-e", script, "--"] }, options });
    await apps.connect({ app: "cursor", access: readonly });
    const pending = apps.test("cursor");
    if (cancel) revoke(db, "cursor");
    return pending;
  };
  const result = await probe([hello, tools]);
  assert.ok(result.ok, result.error);
  assert.equal(result.tools, 1);
  assert.equal((await probe([hello, tools], true)).ok, false, "revoked while testing");
  for (const replies of [[tools], [{ ...hello, jsonrpc: "1.0" }, tools],
    [{ ...hello, result: { ...hello.result, serverInfo: { name: "other", version: VERSION } } }, tools],
    [hello, { ...tools, result: { tools: [] } }], [hello, { ...tools, result: { tools: [null] } }],
    [hello, { ...tools, result: { tools: [{ name: "unrelated", inputSchema: { type: "object" } }] } }],
    [hello, { ...tools, result: { tools: [...tools.result.tools, ...tools.result.tools] } }],
    [hello, hello], [null], [hello, { id: 2, jsonrpc: "2.0", result: null }]]) {
    const failed = await probe(replies);
    assert.equal(failed.ok, false, JSON.stringify(replies));
    assert.ok(failed.error);
  }
});

test("R08/R09: ambiguous JSON and unsafe numbers in other settings survive setup unmodified", async t => {
  const { db, apps, home } = setup(t), file = path.join(home, ".cursor/mcp.json");
  fs.mkdirSync(path.dirname(file));
  for (const text of ['{"key":{"old":"kept","\\u006fld":"second"}}', '{"other":9007199254740993}', '{"other":1e500}', '{"mcpServers":{"astwerk":42}}']) {
    fs.writeFileSync(file, text);
    await assert.rejects(apps.connect({ app: "cursor", access: full }), { status: 409 });
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.deepEqual(grants(db), []);
  }
  const other = { nested: [{ same: "unchanged" }, { same: true }], finite: 0.125 };
  fs.writeFileSync(file, JSON.stringify({ other }));
  await apps.connect({ app: "cursor", access: readonly });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).other, other);
});

for (const extra of [{ env: { ASTWERK_MCP_FILE_ROOTS: "/other" } }, { disabled: true }]) {
  test("R08/R09: disconnect preserves added client preferences (" + Object.keys(extra)[0] + ")", async t => {
    const { db, apps, home } = setup(t), file = path.join(home, ".cursor/mcp.json");
    await apps.connect({ app: "cursor", access: readonly });
    const settings = JSON.parse(fs.readFileSync(file));
    Object.assign(settings.mcpServers.astwerk, extra);
    fs.writeFileSync(file, JSON.stringify(settings));
    assert.notEqual(apps.state().apps.find(app => app.id === "cursor").state, "verbunden");
    await assert.rejects(apps.test("cursor"), { status: 409 });
    await apps.disconnect("cursor");
    assert.throws(grantOf(db, "cursor"), { status: 403 });
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), settings);
  });
}

test("R08/R10: unknown server lists, broken symlinks and stale staging names cannot damage settings", async t => {
  const { home, apps, db } = setup(t), file = path.join(home, ".cursor/mcp.json");
  const unrelated = path.join(home, "notes");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{"mcpServers":["unknown"]}');
  const connect = () => apps.connect({ app: "cursor", access: readonly });
  await assert.rejects(connect(), { status: 409 });
  assert.equal(fs.readFileSync(file, "utf8"), '{"mcpServers":["unknown"]}');
  fs.unlinkSync(file);
  fs.symlinkSync(unrelated, file);
  await assert.rejects(connect(), { status: 409 });
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.throws(grantOf(db, "cursor"), { status: 403 });
  fs.unlinkSync(file);
  fs.writeFileSync(unrelated, "keep");
  fs.symlinkSync(unrelated, file + ".astwerk-neu");
  await connect();
  assert.equal(fs.readFileSync(unrelated, "utf8"), "keep");
  assert.ok(JSON.parse(fs.readFileSync(file)).mcpServers.astwerk);
});

for (const app of ["claude-desktop", "chatgpt", "cursor"]) test("R09: a changed launcher cannot receive the pending grant for " + app, async t => {
  const { db, home, folder } = setup(t), start = { command: "fixture", args: [] };
  fs.mkdirSync(path.join(home, ".config/Claude"), { recursive: true });
  const file = app === "chatgpt" ? path.join(home, ".codex/plugins/astwerk/.mcp.json")
    : app === "cursor" ? path.join(home, ".cursor/mcp.json") : path.join(folder, "Astwerk.mcpb");
  const swap = () => {
    fs.writeFileSync(file, '{"mcpServers":{"astwerk":{"command":"different"}}}');
    return true;
  };
  const apps = connector(db, { start, options: { home, env: {}, platform: "linux" }, open: swap, chatgpt: { open: swap, available: () => true } });
  allow(db, app, readonly);
  const pending = apps.connect({ app, access: full });
  if (app === "cursor") swap();
  await assert.rejects(pending, { status: 409 });
  assert.equal(grantOf(db, app)().writes, false);
  assert.equal(grantOf(db, app)().history, false);
  assert.match(fs.readFileSync(file, "utf8"), /different/);
});

test("R08/R09: withdrawal keeps a changed launcher even when it arrives after lookup", async t => {
  const { home, apps, db } = setup(t), file = path.join(home, ".cursor/mcp.json");
  await apps.connect({ app: "cursor", access: readonly });
  const next = '{"mcpServers":{"astwerk":{"command":"different"}}}';
  const read = fs.readFileSync;
  let changed = false;
  const mock = t.mock.method(fs, "readFileSync", (target, ...args) => {
    const data = read(target, ...args);
    if (!changed && target === file) {
      changed = true;
      fs.writeFileSync(file, next);
    }
    return data;
  });
  try { await apps.disconnect("cursor"); }
  finally { mock.mock.restore(); }
  assert.ok(changed);
  assert.throws(grantOf(db, "cursor"), { status: 403 });
  assert.equal(fs.readFileSync(file, "utf8"), next);
});

for (const stage of ["reconnect", "withdraw", "after removal"]) test("R08/R09: an intervening edit stops the CLI at " + stage,
  { skip: process.platform === "win32" }, async t => {
    const { home, apps, db } = setup(t), file = path.join(home, ".claude.json");
    const initial = '{"keep":1,"mcpServers":{"astwerk":{"command":"fixture","args":["--app","claude-code"]}}}';
    const next = '{"keep":1,"mcpServers":{"astwerk":{"command":"changed"}}}';
    fs.writeFileSync(file, initial);
    fs.writeFileSync(path.join(home, "claude"), '#!/bin/sh\necho "$2" >> "$HOME/calls"\n' +
      'if [ "$2" = remove ]; then echo \'{"keep":1}\' > "$HOME/.claude.json"; else echo \'' + initial + '\' > "$HOME/.claude.json"; fi\n', { mode: 0o700 });
    allow(db, "claude-code", readonly);
    const read = fs.readFileSync, write = fs.writeFileSync;
    let changed = false;
    const swap = () => { changed = true; write(file, next); };
    const mock = stage === "after removal" ? t.mock.method(fs, "readFileSync", (target, ...args) => {
      const data = read(target, ...args);
      if (!changed && target === file && String(data).trim() === '{"keep":1}') swap();
      return data;
    }) : t.mock.method(fs, "writeFileSync", (target, ...args) => {
      write(target, ...args);
      if (String(target).includes(".vor-astwerk-")) swap();
    });
    try {
      if (stage === "withdraw") await apps.disconnect("claude-code");
      else await assert.rejects(apps.connect({ app: "claude-code", access: full }), { status: stage === "reconnect" ? 409 : 502 });
    } finally { mock.mock.restore(); }
    assert.ok(changed);
    assert.equal(fs.readFileSync(file, "utf8"), next);
    if (stage === "after removal") assert.equal(fs.readFileSync(path.join(home, "calls"), "utf8"), "remove\n");
    else assert.equal(fs.existsSync(path.join(home, "calls")), false);
    if (stage === "withdraw") assert.throws(grantOf(db, "claude-code"), { status: 403 });
    else assert.equal(grantOf(db, "claude-code")().writes, false);
  });

test("R08/R13: a moved settings directory cannot redirect a private backup", { skip: process.platform !== "linux" }, async t => {
  const { home, apps, db } = setup(t), dir = path.join(home, ".cursor");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "mcp.json"), '{"keep":1}');
  const write = fs.writeFileSync;
  let changed = false;
  const mock = t.mock.method(fs, "writeFileSync", (dest, ...args) => {
    if (!changed && String(dest).includes(".vor-astwerk-")) {
      fs.renameSync(dir, dir + "-old");
      fs.mkdirSync(dir);
      changed = true;
    }
    write(dest, ...args);
  });
  try { await assert.rejects(apps.connect({ app: "cursor", access: full }), { status: 409 }); }
  finally { mock.mock.restore(); }
  assert.ok(changed);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(fs.readFileSync(path.join(dir + "-old", "mcp.json"), "utf8"), '{"keep":1}');
  assert.deepEqual(grants(db), []);
});

test("R09: a pending grant is rejected if its project is removed during setup", t => {
  const { db, id } = setup(t);
  const finish = prepareGrant(db, "cursor", { write: true, projects: [id] });
  db.run("UPDATE projects SET trashed_at = '2026' WHERE id = ?", id);
  assert.throws(finish, { status: 409 });
  assert.throws(grantOf(db, "cursor"), { status: 403 });
});

test("R08/R09: stand-in CLIs may commit the selected rights after installing a matching entry", { skip: process.platform === "win32" }, async t => {
  const { db, home, apps, id } = setup(t);
  fs.mkdirSync(path.join(home, ".codex"));
  for (const [cli, app, target, content] of [
    ["claude", "claude-code", "$HOME/.claude.json", '{"mcpServers":{"astwerk":{"command":"fixture","args":["--app","claude-code"]}}}'],
    ["codex", "codex", "$CODEX_HOME/config.toml", '[mcp_servers.astwerk]\ncommand = "fixture"\nargs = ["--app", "codex"]'],
  ]) {
    fs.writeFileSync(path.join(home, cli), `#!/bin/sh
if [ "$2" = remove ]; then
  : > "${target}"
  exit 0
fi
printf '%s\\n' '${content}' > "${target}"
`, { mode: 0o700 });
    await apps.connect({ app, access: { write: false, projects: [id] } });
    assert.equal(grantOf(db, app)().writes, false);
    assert.equal(grantOf(db, app)().only.length, 1);
    const { backup } = await apps.connect({ app, access: full });
    assert.equal(grantOf(db, app)().writes, true);
    assert.equal(fs.readFileSync(backup, "utf8").trim(), content);
    assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
  }
});

test("R08/R09: another plugin with the same name is neither replaced nor granted access", async t => {
  const { home, apps, db } = setup(t), market = path.join(home, ".agents/plugins/marketplace.json");
  fs.mkdirSync(path.dirname(market), { recursive: true });
  for (const plugins of [[{ name: "astwerk", source: "./other" }], [null], "unexpected"]) {
    const text = JSON.stringify({ plugins });
    fs.writeFileSync(market, text);
    await assert.rejects(apps.connect({ app: "chatgpt", access: full }), { status: 409 });
    assert.equal(fs.readFileSync(market, "utf8"), text);
    assert.ok(!fs.existsSync(path.join(home, ".codex/plugins/astwerk")));
    assert.throws(grantOf(db, "chatgpt"), { status: 403 });
    assert.equal(chatgpt(apps).state, "unlesbar", "the page must not offer what will be refused");
  }
});

const chatgpt = apps => apps.state().apps.find(app => app.id === "chatgpt");
/** Another installation with its own data, for the same person and the same ChatGPT. */
function installation(t, home, name) {
  const db = openWorkspace(path.join(home, name));
  t.after(() => db.close());
  const start = { command: `/apps/${name}.AppImage`, args: [path.join(db.dir, "verbindungen", "start.mjs"), "--no-sandbox", "mcp", "--data", db.dir], env: { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" } };
  return { db, start, apps: connector(db, { options: { home, env: { PATH: home }, platform: "linux" }, sandbox: home, start }) };
}
const pluginFile = home => path.join(home, ".codex/plugins/astwerk/.mcp.json");
const pluginFiles = home => [pluginFile(home), path.join(home, ".codex/plugins/astwerk/.codex-plugin/plugin.json"), path.join(home, ".agents/plugins/marketplace.json")];

test("ChatGPT may be pointed from another Astwerk to this one and back, each time after a backup", async t => {
  const { home } = setup(t), { apps, db, start } = installation(t, home, "this"), other = installation(t, home, "other"), file = pluginFile(home), lists = path.join(home, ".agents/plugins");
  const read = () => fs.readFileSync(file, "utf8"), backups = () => fs.readdirSync(lists).filter(name => name.startsWith("astwerk.mcp.json.vor-astwerk-")).map(name => path.join(lists, name));
  await other.apps.connect({ app: "chatgpt", access: readonly });
  const theirs = read();
  assert.deepEqual([chatgpt(apps).state, chatgpt(apps).problem, backups()], ["anderer-stand", null, []]);

  await apps.connect({ app: "chatgpt", access: readonly });
  assert.deepEqual(JSON.parse(read()), { mcpServers: { astwerk: { ...start, args: [...start.args, "--app", "chatgpt"] } } });
  assert.equal(chatgpt(apps).state, "wartet");
  assert.equal(grantOf(db, "chatgpt")().writes, false);
  assert.deepEqual(backups().map(name => fs.readFileSync(name, "utf8")), [theirs]);
  if (process.platform !== "win32") assert.equal(fs.statSync(backups()[0]).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), [".codex-plugin", ".mcp.json"], "ChatGPT copies this folder, so nothing else belongs there");
  // Opening ChatGPT again repeats all of this. Nothing changes, so nothing is backed up.
  const before = fs.readdirSync(lists);
  await apps.connect({ app: "chatgpt" });
  assert.deepEqual(fs.readdirSync(lists), before);

  // Its permission is still there, but ChatGPT no longer starts it. It has to say so, and leaving must take nothing away from this Astwerk.
  const mine = read();
  assert.deepEqual([chatgpt(other.apps).state, grants(other.db).length], ["anderer-stand", 1]);
  await other.apps.disconnect("chatgpt");
  assert.deepEqual([read(), chatgpt(other.apps).state], [mine, "anderer-stand"]);
  await other.apps.connect({ app: "chatgpt", access: readonly });
  assert.equal(read(), theirs);
  // The list of plugins may be gone while the plugin is still there.
  fs.rmSync(path.join(home, ".agents"), { recursive: true });
  await apps.connect({ app: "chatgpt", access: readonly });
  assert.deepEqual([read(), backups().map(name => fs.readFileSync(name, "utf8"))], [mine, [theirs]]);
});

test("an installation without an AppImage is recognised as Astwerk as well", async t => {
  const { home } = setup(t), { apps } = installation(t, home, "this"), file = pluginFile(home);
  await installation(t, home, "other").apps.connect({ app: "chatgpt", access: readonly });
  for (const [args, env] of [[["C:\\Program Files\\Astwerk\\resources\\app\\bin\\astwerk.mjs", "mcp", "--data", "C:\\Users\\me\\Astwerk Desktop"], { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" }],
    [["--disable-warning=ExperimentalWarning", "/opt/astwerk/bin/astwerk.mjs", "mcp", "--data", "/home/me/.local/share/astwerk"], { ASTWERK_ENV: "production" }],
    [["-c", "set -eu\numask 077\n./squashfs-root/astwerk \"$@\"", "astwerk-mcp", "/home/me/Astwerk.AppImage", "mcp", "--data", "/home/me/.local/share/astwerk"], { ELECTRON_RUN_AS_NODE: "1", ASTWERK_ENV: "production" }]]) {
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { astwerk: { command: "other", args: [...args, "--app", "chatgpt"], env } } }));
    assert.equal(chatgpt(apps).state, "anderer-stand", args[0]);
  }
});

for (const [what, edit] of Object.entries({
  "another server": config => { config.mcpServers.mine = { command: "mine", args: [] }; },
  "a variable": config => { config.mcpServers.astwerk.env.MINE = "1"; },
  "another value of a variable": config => { config.mcpServers.astwerk.env.ASTWERK_ENV = "mine"; },
  "unusable variables": config => { config.mcpServers.astwerk.env = "mine"; },
  "a setting": config => { config.mcpServers.astwerk.startup_timeout_sec = 60; },
  "an argument at the end": config => { config.mcpServers.astwerk.args.push("--mine"); },
  "an argument in between": config => { config.mcpServers.astwerk.args.splice(-2, 0, "--mine"); },
  "a program of their own": config => { config.mcpServers.astwerk.args = ["mine.py", "--app", "chatgpt"]; },
  "the name of another app": config => { config.mcpServers.astwerk.args.splice(-1, 1, "codex"); },
})) test("the plugin of another Astwerk with " + what + " added by hand stays, and the page says so before the click", async t => {
  const { home } = setup(t), { apps, db } = installation(t, home, "this"), other = installation(t, home, "other"), file = pluginFile(home);
  await other.apps.connect({ app: "chatgpt", access: readonly });
  const config = JSON.parse(fs.readFileSync(file));
  edit(config);
  const text = JSON.stringify(config);
  fs.writeFileSync(file, text);
  assert.equal(chatgpt(apps).state, "unlesbar");
  assert.match(chatgpt(apps).problem, /\.mcp\.json hat einen unbekannten Aufbau/);
  await assert.rejects(apps.connect({ app: "chatgpt", access: full }), { status: 409 });
  assert.equal(fs.readFileSync(file, "utf8"), text);
  assert.throws(grantOf(db, "chatgpt"), { status: 403 });
  // Where it belongs to, the page calls nothing connected that its own test would refuse.
  assert.equal(chatgpt(other.apps).state, { "another server": "wartet", "unusable variables": "fehlt" }[what] ?? "anderer-stand");
});

test("a plugin folder that cannot be used is named before the click", { skip: process.platform === "win32" }, async t => {
  const { home, db } = setup(t), told = (options) => {
    const { state, problem } = chatgpt(connector(db, { options: { home, env: { PATH: home }, platform: "linux", ...options }, sandbox: home, start: { command: "fixture", args: [] } }));
    return [state, problem];
  };
  assert.deepEqual(told({ env: { PATH: home, CODEX_HOME: path.join(path.dirname(home), "codex-elsewhere") } }), ["unlesbar", "Der Ordner von Codex liegt außerhalb des Benutzerordners. Trage Astwerk in ChatGPT bitte von Hand ein."]);
  assert.deepEqual(told({ home: home + path.sep }), ["fehlt", null], "a home folder may be written with a slash at its end");
  for (const link of [".codex", ".agents"].map(name => path.join(home, name))) {
    fs.mkdirSync(path.join(home, "dotfiles"), { recursive: true });
    fs.symlinkSync(path.join(home, "dotfiles"), link, "dir");
    assert.deepEqual(told(), ["unlesbar", `${link} ist eine Verknüpfung. Astwerk ändert dort nichts.`]);
    fs.unlinkSync(link);
  }
});

/** The disk is full once this file is to be put in its place, new or instead of an earlier one. The folder may have another name by then. */
function fullFor(t, file) {
  const original = fs.openSync, stage = path.basename(file) + ".";
  return t.mock.method(fs, "openSync", (target, ...args) => {
    if (path.basename(String(target)).startsWith(stage) && String(target).endsWith(".neu")) throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return original(target, ...args);
  });
}

test("a setup that fails half way leaves ChatGPT with the other Astwerk", async t => {
  const { home } = setup(t), { apps, db } = installation(t, home, "this"), other = installation(t, home, "other"), [file, , market] = pluginFiles(home);
  await other.apps.connect({ app: "chatgpt", access: readonly });
  const theirs = fs.readFileSync(file, "utf8");
  fs.rmSync(market); // so that the list has to be written once more
  const mock = fullFor(t, market);
  await assert.rejects(apps.connect({ app: "chatgpt", access: full }));
  mock.mock.restore();
  assert.equal(fs.readFileSync(file, "utf8"), theirs);
  assert.deepEqual([chatgpt(other.apps).state, grants(db)], ["wartet", []]);
});

test("a plugin that another Astwerk took over and removed counts as missing, and opening ChatGPT again brings it back", async t => {
  const { home } = setup(t), { apps, db } = installation(t, home, "this"), other = installation(t, home, "other");
  await apps.connect({ app: "chatgpt", access: full });
  trace(db, "chatgpt", "start");
  assert.equal(chatgpt(apps).state, "verbunden");
  await other.apps.connect({ app: "chatgpt", access: readonly });
  await other.apps.disconnect("chatgpt");
  assert.equal(chatgpt(apps).state, "wartet", "there is nothing left that ChatGPT could start");
  await apps.connect({ app: "chatgpt" });
  assert.deepEqual([chatgpt(apps).state, grants(db)[0].write], ["wartet", true], "until ChatGPT has started it from there");
  for (const file of pluginFiles(home)) {
    trace(db, "chatgpt", "start");
    assert.equal(chatgpt(apps).state, "verbunden", file);
    fs.rmSync(file);
    assert.equal(chatgpt(apps).state, "wartet", file);
    await apps.connect({ app: "chatgpt" });
    assert.ok(pluginFiles(home).every(each => fs.existsSync(each)), file);
  }
});

/** What ChatGPT 26.1218 does with a plugin it has connected: it copies the folder once more when the version there is another one, and otherwise keeps what it has. */
function chatgptCopy(home) {
  const [config, manifest, market] = pluginFiles(home), json = file => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null);
  let copy = null;
  return () => {
    const version = json(manifest)?.version;
    if (json(market)?.plugins.length && version && version !== copy?.version) copy = { version, starts: json(config) };
    return copy;
  };
}

/** The same data folder with the program at another place, as after moving the AppImage. */
const moved = (home, { db, start }) => ({ db, apps: connector(db, { options: { home, env: { PATH: home }, platform: "linux" }, sandbox: home, start: { ...start, command: "/moved/Astwerk.AppImage" } }) });

test("every setup gets a new plugin version, so ChatGPT replaces its copy, whatever that is", async t => {
  const { home } = setup(t), look = chatgptCopy(home), seen = [], first = installation(t, home, "this");
  for (const { apps } of [first, first, installation(t, home, "other"), moved(home, first), first]) {
    await apps.connect({ app: "chatgpt", access: readonly });
    assert.deepEqual(look().starts, JSON.parse(fs.readFileSync(pluginFile(home))));
    seen.push(look().version);
  }
  assert.equal(new Set(seen).size, seen.length);
  for (const version of seen) assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.]+)?\+[\da-f]{8}\.[\da-f]{8}$/);
});

test("a card only says “connected” while ChatGPT works in its data folder, whatever is clicked in which order", async t => {
  const { home } = setup(t), look = chatgptCopy(home), first = installation(t, home, "this"), all = [first, installation(t, home, "other"), moved(home, first)];
  let copy = null, seed = 7;
  const chance = n => (seed = (seed * 48271) % 2147483647) % n, folder = settings => settings?.mcpServers.astwerk.args[4], steps = [], seen = new Set();
  const actions = {
    connect: ({ apps }) => apps.connect({ app: "chatgpt", access: readonly }), again: ({ apps, db }) => grants(db).length && apps.connect({ app: "chatgpt" }), disconnect: ({ apps }) => apps.disconnect("chatgpt"),
    "ChatGPT reads the list": () => { copy = look(); }, "a new chat": () => trace(all.find(({ db }) => db.dir === folder(copy?.starts))?.db ?? first.db, copy ? "chatgpt" : "", "start"),
  }, names = Object.keys(actions);
  for (let n = 0; n < 400; n++) {
    const name = names[chance(names.length)], who = chance(all.length);
    steps.push(`${name} ${who}`);
    await actions[name](all[who]);
    all.forEach(({ db, apps }, i) => {
      const { state } = chatgpt(apps);
      seen.add(state);
      if (state === "verbunden") assert.equal(folder(copy?.starts), db.dir, `card ${i} after ${steps.slice(-8).join(", ")}`);
      if (state === "verschoben") assert.equal(db.dir, first.db.dir, `card ${i} speaks of a move after ${steps.slice(-8).join(", ")}, but it is another Astwerk`);
    });
  }
  assert.deepEqual([...seen].sort(), ["anderer-stand", "fehlt", "verbunden", "verschoben", "wartet"]);
});

test("a setup that breaks off between the plugin and its version never passes for connected, and the next click repairs it", async t => {
  const { home } = setup(t), { apps, db } = installation(t, home, "this"), other = installation(t, home, "other"), look = chatgptCopy(home), [config, manifest] = pluginFiles(home);
  await apps.connect({ app: "chatgpt", access: readonly });
  trace(db, "chatgpt", "start");
  await other.apps.connect({ app: "chatgpt", access: readonly });
  const theirs = look().starts;
  const mock = fullFor(t, manifest);
  await assert.rejects(apps.connect({ app: "chatgpt" }));
  mock.mock.restore();
  assert.deepEqual([look().starts, chatgpt(apps).state], [theirs, "wartet"]);
  await apps.connect({ app: "chatgpt" });
  assert.deepEqual(look().starts, JSON.parse(fs.readFileSync(config)));
  // The same if somebody puts the saved entry back by hand: ChatGPT still has the copy that belongs to the version.
  trace(db, "chatgpt", "start");
  const mine = fs.readFileSync(config);
  await other.apps.connect({ app: "chatgpt" });
  look();
  fs.writeFileSync(config, mine);
  assert.deepEqual([look().starts, chatgpt(apps).state], [theirs, "wartet"]);
});

test("an empty file that a setup left behind when it was cut off does not lock ChatGPT out", async t => {
  const { home } = setup(t), { apps, db } = installation(t, home, "this"), files = pluginFiles(home).slice(0, 2);
  for (const file of files) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  for (const empty of [files, [files[0]], [files[1]]]) {
    for (const file of empty) fs.writeFileSync(file, "");
    assert.deepEqual([chatgpt(apps).problem, chatgpt(apps).state], [null, grants(db).length ? "wartet" : "fehlt"]);
    await apps.connect({ app: "chatgpt", access: readonly });
    for (const file of files) assert.ok(JSON.parse(fs.readFileSync(file)));
    trace(db, "chatgpt", "start");
    assert.equal(chatgpt(apps).state, "verbunden");
  }
});

/** Runs `act` again and again, and lets `event` happen one step later each time, before a file of the plugin is read or its next version begun. `check` hears of every moment. */
async function atEveryStep(t, { prepare, act, event, check }) {
  const names = ["readFileSync", "writeFileSync", "openSync"], real = Object.fromEntries(names.map(name => [name, fs[name]]));
  for (let moment = 1; ; moment++) {
    await prepare();
    let step = 0;
    const mocks = names.map(name => t.mock.method(fs, name, (target, ...args) => {
      if (/[\\/]\.(?:codex|agents)[\\/]|[\\/](?:marketplace|plugin|\.mcp)\.json\.[\da-f-]+\.neu$/.test(String(target)) && ++step === moment) { mocks.forEach(({ mock }) => mock.restore()); event(); }
      return real[name](target, ...args);
    }));
    const error = await act().then(() => null, error => error);
    mocks.forEach(({ mock }) => mock.restore());
    if (step < moment) return moment - 1;
    await check(error, moment);
  }
}

test("disconnecting leaves a plugin alone that another Astwerk takes over meanwhile", async t => {
  const { home } = setup(t), { apps } = installation(t, home, "this"), files = pluginFiles(home), read = () => files.map(file => fs.readFileSync(file, "utf8"));
  await installation(t, home, "other").apps.connect({ app: "chatgpt", access: readonly });
  const theirs = read();
  const moments = await atEveryStep(t, {
    prepare: () => apps.connect({ app: "chatgpt", access: readonly }),
    act: () => apps.disconnect("chatgpt"),
    event: () => files.forEach((file, i) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, theirs[i]); }),
    check: (error, moment) => assert.deepEqual([error, read()], [null, theirs], `taken over at step ${moment}`),
  });
  assert.ok(moments > 10, `only ${moments} moments`);
  assert.deepEqual(files.map(file => fs.existsSync(file)), [false, false, true], "without anybody else the plugin goes");
});

test("a plugin that another program lists while Astwerk connects or disconnects is never lost", async t => {
  const { home } = setup(t), { apps } = installation(t, home, "this"), market = pluginFiles(home)[2], foreign = { name: "foreign", source: "./foreign" };
  for (const [act, before] of [["connect", "disconnect"], ["disconnect", "connect"]]) {
    const run = what => (what === "connect" ? apps.connect({ app: "chatgpt", access: readonly }) : apps.disconnect("chatgpt"));
    const moments = await atEveryStep(t, {
      prepare: async () => { fs.rmSync(path.join(home, ".agents"), { recursive: true, force: true }); await run("connect"); if (before === "disconnect") await run("disconnect"); },
      act: () => run(act),
      event() { const list = JSON.parse(fs.readFileSync(market)); fs.writeFileSync(market, JSON.stringify({ ...list, plugins: [...list.plugins.filter(({ name }) => name !== "foreign"), foreign] })); },
      check(error, moment) {
        assert.deepEqual(JSON.parse(fs.readFileSync(market)).plugins.filter(({ name }) => name === "foreign"), [foreign], `${act}, step ${moment}`);
        assert.ok(!error || error.status === 409, error?.stack);
      },
    });
    assert.ok(moments > 5, `only ${moments} moments`);
  }
});

test("a setup during which the other Astwerk disconnects never passes for complete while a part is missing", async t => {
  const { home } = setup(t), { apps } = installation(t, home, "this"), other = installation(t, home, "other"), files = pluginFiles(home), [config, , market] = files;
  let theirs;
  const whole = () => files.every(file => fs.existsSync(file)) && JSON.parse(fs.readFileSync(market)).plugins.length === 1 && chatgpt(apps).state === "wartet";
  const moments = await atEveryStep(t, {
    prepare: async () => { fs.rmSync(path.join(home, ".agents"), { recursive: true, force: true }); await other.apps.connect({ app: "chatgpt", access: readonly }); theirs = fs.readFileSync(config, "utf8"); },
    act: () => apps.connect({ app: "chatgpt", access: readonly }),
    event() {
      if (fs.readFileSync(config, "utf8") !== theirs) return;
      fs.writeFileSync(market, JSON.stringify({ ...JSON.parse(fs.readFileSync(market)), plugins: [] }));
      for (const file of files.slice(0, 2)) fs.rmSync(file);
    },
    async check(error, moment) {
      if (error) assert.equal(error.status, 409, `${moment}: ${error.stack}`);
      else assert.ok(whole(), `said to be done after step ${moment}`);
      await apps.connect({ app: "chatgpt", access: readonly });
      assert.ok(whole(), `the next click repairs what happened at step ${moment}`);
    },
  });
  assert.ok(moments > 10, `only ${moments} moments`);
});

for (const [what, before] of Object.entries({
  "another Astwerk": () => {},
  "another Astwerk that is no longer listed": ([, , market]) => fs.rmSync(market),
  "nothing there": files => files.forEach(file => fs.rmSync(file)),
  "a part of the plugin missing": ([, manifest]) => fs.rmSync(manifest),
})) test("whenever ChatGPT takes its copy during a setup, it ends up with this Astwerk (" + what + ")", async t => {
  const { home } = setup(t), { apps } = installation(t, home, "this"), other = installation(t, home, "other"), files = pluginFiles(home);
  let look;
  const moments = await atEveryStep(t, {
    async prepare() {
      look = chatgptCopy(home);
      await other.apps.connect({ app: "chatgpt", access: readonly });
      look();
      before(files);
    },
    act: () => apps.connect({ app: "chatgpt", access: readonly }),
    event() {
      const copy = look(), listed = fs.existsSync(files[2]) && JSON.parse(fs.readFileSync(files[2])).plugins.length;
      assert.ok(!copy || copy.starts, "no copy of half a plugin");
      assert.ok(!listed || what !== "nothing there" || files.every(file => fs.existsSync(file)), "a new plugin is listed once it is whole");
    },
    check: (error, moment) => assert.deepEqual([error, look().starts], [null, JSON.parse(fs.readFileSync(files[0]))], `copied at step ${moment}`),
  });
  assert.ok(moments > 5, `only ${moments} moments`);
});

for (const name of [".codex-plugin/plugin.json", ".mcp.json"]) {
  test("R08/R09: reconnect and disconnect preserve edits in " + name, async t => {
    const { apps, db } = setup(t), result = await apps.connect({ app: "chatgpt", access: readonly });
    const file = path.join(result.file, name);
    const changed = JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), notes: "mine" });
    fs.writeFileSync(file, changed);
    await assert.rejects(apps.connect({ app: "chatgpt", access: full }), { status: 409 });
    assert.equal(grantOf(db, "chatgpt")().writes, false);
    await apps.disconnect("chatgpt");
    assert.throws(grantOf(db, "chatgpt"), { status: 403 });
    assert.equal(fs.readFileSync(file, "utf8"), changed);
  });
}

test("R06/R08: plugin and extension files may not be redirected through links", async t => {
  const { home, apps, db, folder } = setup(t), other = path.join(home, "other");
  fs.mkdirSync(other);
  const plugins = path.join(home, ".codex/plugins");
  fs.mkdirSync(plugins, { recursive: true });
  fs.symlinkSync(other, path.join(plugins, "astwerk"), "dir");
  await assert.rejects(apps.connect({ app: "chatgpt", access: full }), { status: 409 });
  assert.deepEqual(fs.readdirSync(other), []);
  fs.mkdirSync(folder, { recursive: true });
  const unrelated = path.join(home, "notes");
  fs.writeFileSync(unrelated, "mine");
  fs.symlinkSync(unrelated, path.join(folder, "Astwerk.mcpb"));
  await assert.rejects(apps.connect({ app: "claude-desktop", access: full }), { status: 409 });
  assert.equal(fs.readFileSync(unrelated, "utf8"), "mine");
  assert.deepEqual(grants(db), []);
});

test("R08/R13: a new client file created at publication is preserved without granting access", { skip: process.platform === "win32" }, async t => {
  const { apps, db, home } = setup(t), file = path.join(home, ".cursor/mcp.json");
  let inserted = false;
  for (const op of ["linkSync", "renameSync"]) {
    const original = fs[op];
    t.mock.method(fs, op, (from, to) => {
      if (!inserted && path.basename(to) === "mcp.json") {
        inserted = true;
        fs.writeFileSync(file, '{"version":2}', { flag: "wx" });
      }
      return original(from, to);
    });
  }
  try { await assert.rejects(apps.connect({ app: "cursor", access: full }), { status: 409 }); }
  finally { t.mock.restoreAll(); }
  assert.ok(inserted);
  assert.equal(fs.readFileSync(file, "utf8"), '{"version":2}');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["mcp.json"]);
  assert.deepEqual(grants(db), []);
});

test("R08/R13: moving a client folder during setup cannot redirect the settings or authorize a client", { skip: process.platform !== "linux" }, async t => {
  const { home, apps, db } = setup(t), folder = path.join(home, ".cursor"), other = path.join(home, "other");
  for (const dir of [folder, other]) fs.mkdirSync(dir);
  const open = fs.openSync;
  let moved = false;
  const mock = t.mock.method(fs, "openSync", (file, ...args) => {
    if (!moved && path.basename(file).startsWith("mcp.json.")) {
      moved = true;
      fs.renameSync(folder, folder + ".before");
      fs.symlinkSync(other, folder, "dir");
    }
    return open(file, ...args);
  });
  try { await assert.rejects(apps.connect({ app: "cursor", access: full }), { status: 409 }); }
  finally { mock.mock.restore(); }
  assert.ok(moved);
  assert.deepEqual(fs.readdirSync(other), []);
  assert.deepEqual(fs.readdirSync(folder + ".before"), []);
  assert.deepEqual(grants(db), []);
});

test("R08: an existing settings link stays a link and keeps other client entries", { skip: process.platform === "win32" }, async t => {
  const { apps, home } = setup(t), file = path.join(home, ".cursor/mcp.json"), original = path.join(home, "settings.json");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(original, '{"other":1}', { mode: 0o600 });
  fs.symlinkSync(original, file);
  const { backup } = await apps.connect({ app: "cursor", access: readonly });
  assert.equal(fs.readFileSync(backup, "utf8"), '{"other":1}');
  assert.ok(JSON.parse(fs.readFileSync(original)).mcpServers.astwerk);
  await apps.disconnect("cursor");
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(original)).other, 1);
});

for (const first of ['{"version":1}', null]) test("R08: what an app saves while Windows keeps its settings from being replaced stays, " + (first ? "in place of the known ones" : "as the first ones"), async t => {
  const { apps, db, home } = setup(t), file = path.join(home, ".cursor/mcp.json"), { platform } = process, original = fs.renameSync;
  fs.mkdirSync(path.dirname(file));
  if (first) fs.writeFileSync(file, first);
  let saved = false;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (saved || path.basename(to) !== "mcp.json") return original(from, to);
    saved = true;
    fs.writeFileSync(file, '{"version":2}');
    throw Object.assign(new Error("in use"), { code: "EPERM" });
  });
  Object.defineProperty(process, "platform", { value: "win32" });
  try { await assert.rejects(apps.connect({ app: "cursor", access: full }), { status: 409 }); }
  finally { Object.defineProperty(process, "platform", { value: platform }); }
  assert.ok(saved);
  assert.equal(fs.readFileSync(file, "utf8"), '{"version":2}');
  assert.deepEqual(grants(db), []);
  assert.ok(!fs.readdirSync(path.dirname(file)).some(name => name.endsWith(".neu")));
});

test("R08: a late external edit wins over a staged settings change", async t => {
  const { apps, db, home } = setup(t), file = path.join(home, ".cursor/mcp.json");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{"version":1}');
  const original = fs.writeFileSync;
  const mock = t.mock.method(fs, "writeFileSync", (dest, ...args) => {
    original(dest, ...args);
    if (fs.readdirSync(path.dirname(file)).some(name => name.startsWith("mcp.json.") && name.endsWith(".neu"))) original(file, '{"version":2}');
  });
  try { await assert.rejects(apps.connect({ app: "cursor", access: full }), { status: 409 }); }
  finally { mock.mock.restore(); }
  assert.equal(fs.readFileSync(file, "utf8"), '{"version":2}');
  assert.deepEqual(grants(db), []);
  assert.ok(!fs.readdirSync(path.dirname(file)).some(name => name.endsWith(".neu")));
});

test("R09/R10: a replacement grant installed during a permission read invalidates that read", { skip: process.platform === "win32" }, t => {
  const { db, folder } = setup(t);
  allow(db, "cursor", full);
  const replacement = folder + ".next";
  fs.mkdirSync(replacement);
  fs.writeFileSync(path.join(replacement, "cursor.json"), JSON.stringify({ write: false, history: false, projects: null }));
  const original = fs.fstatSync;
  let changed = false;
  const mock = t.mock.method(fs, "fstatSync", (...args) => {
    const stat = original(...args);
    if (!changed) {
      changed = true;
      fs.renameSync(folder, folder + ".before");
      fs.renameSync(replacement, folder);
    }
    return stat;
  });
  try { assert.throws(grantOf(db, "cursor"), { status: 403 }); }
  finally { mock.mock.restore(); }
  assert.equal(grantOf(db, "cursor")().writes, false);
});

test("R05/R09: non-string application ids do not grant rights or revoke another application", async t => {
  const { apps, db } = setup(t);
  allow(db, "cursor", readonly);
  for (const app of [["cursor"], { toString: "cursor" }, null]) {
    await assert.rejects(apps.connect({ app, access: full }), { status: 404 });
    assert.throws(() => revoke(db, app), { status: 404 });
    assert.equal(grantOf(db, "cursor")().writes, false);
  }
});

test("R09: a later grant change or cancellation wins even after the replacement has been staged", t => {
  const { db, id, folder } = setup(t), file = path.join(folder, "cursor.json");
  const original = fs.writeFileSync;
  for (const action of ["cancel", "narrow", "replace"]) {
    allow(db, "cursor", readonly);
    const mock = t.mock.method(fs, "writeFileSync", (dest, ...args) => {
      original(dest, ...args);
      const stage = fs.readdirSync(folder).find(name => name.startsWith("cursor.json.") && name.endsWith(".neu"));
      if (!stage) return;
      if (action === "cancel") revoke(db, "cursor");
      if (action === "narrow") original(file, JSON.stringify({ write: false, history: false, projects: ["only-this-key"] }));
      if (action === "replace") {
        fs.renameSync(path.join(folder, stage), path.join(folder, "moved-by-fixture"));
        original(path.join(folder, stage), JSON.stringify({ write: true, history: true, projects: null }));
      }
    });
    try { assert.throws(() => change(db, "cursor", { write: true, projects: [id] }), error => [403, 409].includes(error.status)); }
    finally { mock.mock.restore(); }
    if (action === "cancel") assert.throws(grantOf(db, "cursor"), { status: 403 });
    else assert.equal(grantOf(db, "cursor")().writes, false);
    if (action === "narrow") assert.deepEqual(grantOf(db, "cursor")().only, ["only-this-key"]);
  }
});

test("R09/M1: each grant uses the project identity and effective access actually shown", t => {
  const { db, id } = setup(t), projects = [id];
  allow(db, "cursor", { write: false, projects });
  const saved = grants(db).find(g => g.app === "cursor");
  const expectedProjects = [[id, "Garden", "write", false]];
  const choice = { write: true, projects, expectedProjects };
  for (const [field, other, original] of [["name", "Another", "Garden"], ["ai_access", "none", "write"], ["archived_at", "today", null]]) {
    const finish = prepareGrant(db, "cursor", choice);
    db.run(`UPDATE projects SET ${field} = ? WHERE id = ?`, other, id);
    assert.throws(finish, { status: 409 });
    assert.throws(() => prepareGrant(db, "cursor", choice), { status: 409 });
    assert.throws(() => prepareGrant(db, "cursor", { ...choice, projects: null }), { status: 409 });
    db.run(`UPDATE projects SET ${field} = ? WHERE id = ?`, original, id);
    assert.deepEqual(grants(db).find(g => g.app === "cursor"), saved);
  }
  for (const invalid of [[], null, {}, [expectedProjects[0], expectedProjects[0]]])
    assert.throws(() => prepareGrant(db, "cursor", { ...choice, expectedProjects: invalid }), { status: 409 });
  createProject(db, "Unrelated");
  prepareGrant(db, "cursor", choice)();
  assert.equal(grants(db).find(g => g.app === "cursor").write, true);
});
