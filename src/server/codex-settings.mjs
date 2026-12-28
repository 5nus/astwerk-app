// The CLI owns this file. Locate its tables in the original text so checking a
// change or restoring an approval never rewrites another part of the document.
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";

const invalid = () => { throw new SyntaxError(); };
const names = field => getStaticTOMLValue(field.key);
const isServer = field => names(field)[0] === "astwerk";

// Inline and dotted entries can name the same server, but cannot be removed
// as one block of tables. Never treat one of them as a missing server.
function serverTables(text) {
  const { body } = parseTOML(text, { tomlVersion: "1.1" }).body[0];
  const tables = [];
  let next;
  for (const [index, node] of body.entries()) {
    if (node.type === "TOMLKeyValue") {
      const [root, server] = names(node);
      if (root !== "mcp_servers") continue;
      if (server === "astwerk" || (server === undefined &&
          (node.value.type !== "TOMLInlineTable" || node.value.body.some(isServer)))) invalid();
      continue;
    }
    const [root, server] = node.resolvedKey;
    if (root !== "mcp_servers") continue;
    if (typeof server === "number" || (server === undefined && node.body.some(isServer))) invalid();
    if (server !== "astwerk") continue;
    if (node.kind !== "standard" || (tables.length ? index !== next : node.resolvedKey.length !== 2)) invalid();
    tables.push(node);
    next = index + 1;
  }
  return tables;
}

function readEntry(tables) {
  const fields = new Map(), env = new Map(), tools = new Map();
  for (const table of tables) {
    const [, , section, tool] = table.resolvedKey;
    let target, known;
    if (section === undefined) [target, known] = [fields, /^(command|args)$/];
    else if (section === "env" && tool === undefined) [target, known] = [env, /^[A-Za-z_][A-Za-z_0-9]*$/];
    else if (section === "tools" && table.resolvedKey.length === 4 && /^[\w-]+$/.test(tool)) {
      // "Allow and don't ask me again" changes nothing about what Codex starts.
      target = new Map();
      known = /^approval_mode$/;
      tools.set(tool, target);
    } else invalid();
    for (const field of table.body) {
      const [name, subkey] = names(field);
      if (subkey !== undefined || !known.test(name) || target.has(name)) invalid();
      const { value } = field;
      if (target === fields && name === "args") {
        if (value.type !== "TOMLArray" || value.elements.some(v => v.kind !== "string")) invalid();
        target.set(name, value.elements.map(v => v.value));
      } else {
        if (value.kind !== "string") invalid();
        target.set(name, value.value);
      }
    }
  }
  if (!fields.has("command")) invalid();
  return { command: fields.get("command"), args: fields.get("args") ?? [], env: Object.fromEntries(env),
    tools: Object.fromEntries([...tools].filter(([, own]) => own.size).map(([name, own]) => [name, own.get("approval_mode")])) };
}

function locate(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes ?? new Uint8Array());
  const tables = serverTables(text);
  if (!tables.length) return { text, entry: null };
  // Codex removes the blank lines before the table and keeps those before
  // its neighbour. Keep any comment outside the entry in the comparison.
  const before = text.slice(0, tables[0].range[0]);
  const start = before.indexOf("\n", before.trimEnd().length) + 1;
  const newline = text.indexOf("\n", tables.at(-1).range[1]);
  return { text, entry: readEntry(tables), start, end: newline < 0 ? text.length : newline + 1 };
}

export function codexSettings(bytes) {
  const { text, entry, start, end } = locate(bytes);
  return { entry, rest: (entry ? text.slice(0, start) + text.slice(end) : text).trim() };
}

/** The settings with these tools allowed in the entry as well: { name: approval mode }. */
export function allowTools(bytes, tools) {
  const { text, entry, end } = locate(bytes);
  if (!entry) invalid();
  const tables = Object.entries(tools).map(([name, mode]) => `\n[mcp_servers.astwerk.tools.${name}]\napproval_mode = ${JSON.stringify(mode)}\n`);
  // Count from the end. The decoder may have consumed an initial UTF-8 BOM.
  const at = bytes.byteLength - Buffer.byteLength(text.slice(end));
  return Buffer.concat([bytes.subarray(0, at), Buffer.from(tables.join("")), bytes.subarray(at)]);
}
