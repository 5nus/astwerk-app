import { test } from "node:test";
import assert from "node:assert/strict";
import { allowTools, codexSettings } from "../src/server/codex-settings.mjs";

const example = 'instructions = """\n[mcp_servers.astwerk]\n"""';
const escaped = String.raw`[mcp_servers."\u0061stwerk"]
command = "node"
args = ["a"]`;

test("B185: table headings in instructions are only text", () => {
  for (const text of [example, "note = '''\n[mcp_servers.astwerk]\ncommand = \"node\"\n'''",
    'help = ["""\n[mcp_servers.astwerk]\n"""]', '# [mcp_servers.astwerk]', '["mcp_servers.astwerk"]\nx = 1']) {
    assert.deepEqual(codexSettings(Buffer.from(text)), { entry: null, rest: text });
  }
});

test("B185: decoded keys select the real server, including its environment and tool settings", () => {
  const entry = { command: "node", args: ["a"], env: {}, tools: {} };
  assert.deepEqual(codexSettings(Buffer.from(escaped)), { entry, rest: "" });
  const env = String.raw`["mcp_\U00000073ervers".astwerk.env]
KEY = "value"`;
  const other = '[profiles.demo]\nmodel = "local"';
  const text = [example, escaped, env, other].join("\r\n");
  const original = Buffer.from(text);
  const updated = allowTools(original, { get_item: "approve" });
  assert.equal(original.toString(), text);
  assert.ok(updated.toString().startsWith([example, escaped, env].join("\r\n")));
  assert.ok(updated.toString().endsWith(other));
  assert.deepEqual(codexSettings(updated), {
    entry: { ...entry, env: { KEY: "value" }, tools: { get_item: "approve" } },
    rest: example + "\r\n" + other,
  });
});

test("restoring a tool approval preserves the original UTF-8 bytes around the insertion", () => {
  const after = Buffer.from('# 🔒\r\n[profiles.work]\r\nmodel = "local"\r\n');
  for (const prefix of ["", "\uFEFF"]) {
    const before = Buffer.from(prefix + 'model = "🔧"\r\n' + escaped + '\r\n');
    const original = Buffer.concat([before, after]);
    const updated = allowTools(original, { get_item: "approve" });
    assert.deepEqual(updated.subarray(0, before.length), before);
    assert.deepEqual(updated.subarray(-after.length), after);
    assert.deepEqual(codexSettings(updated).entry.tools, { get_item: "approve" });
  }
});

test("B185: conflicting, indirect and incomplete entries never invite a second entry", () => {
  for (const text of [escaped + "\n[mcp_servers.astwerk]\ncommand = 'other'", example.slice(0, -1),
    String.raw`[mcp_servers]
"\u0061stwerk".command = "node"`, String.raw`mcp_servers = { "\u0061stwerk" = { command = "node" } }`,
    escaped + "\n[other]\n[mcp_servers.astwerk.env]\nVAR='1'", "[[mcp_servers.astwerk]]\ncommand = 'node'"]) {
    assert.throws(() => codexSettings(Buffer.from(text)), SyntaxError, text);
    assert.throws(() => allowTools(Buffer.from(text), { get_item: "approve" }), SyntaxError, text);
  }
});

test("removing the server leaves the spacing and comments of the next table to Codex", () => {
  for (const gap of ["", "\n", "\n\n"]) {
    const after = '\n# Keep this\n[other]\nkey = "a"';
    const before = 'model = "x"\n';
    const bytes = Buffer.from(before + gap + escaped + "\n" + after);
    assert.equal(codexSettings(bytes).rest, before + after);
  }
});
