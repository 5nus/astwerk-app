// Recognize only the stdio entry emitted by "codex mcp add". Keep unrelated
// TOML byte-for-byte, and never infer a command from a subset of its arguments.
const SECTION = /^\[mcp_servers\.astwerk\][ \t]*\r?\n([\s\S]*?)(?=^[ \t]*\[(?!mcp_servers\.astwerk\.)|(?![\s\S]))/m;
// The same entry spelled by hand. Codex reads all of these too, so none may pass for "not connected".
const OTHER = [
  /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*astwerk[ \t]*[.\]]/m, // [mcp_servers.astwerk]
  /^[ \t]*\[[ \t]*mcp_servers[ \t]*\][^\n]*\n(?:(?![ \t]*\[)[^\n]*\n)*?[ \t]*astwerk[ \t]*[.=]/m, // [mcp_servers], and below it astwerk = …
  // Only above the first table do these mean the servers of Codex.
  /^(?:(?![ \t]*\[)[^\n]*\n)*?[ \t]*mcp_servers[ \t]*\.[ \t]*astwerk[ \t]*[.=]/, // mcp_servers.astwerk.command = …
  /^(?:(?![ \t]*\[)[^\n]*\n)*?[ \t]*mcp_servers[ \t]*=[ \t]*\{(?:[^}]*,)?\s*astwerk[ \t]*[.=]/, // mcp_servers = { astwerk = …
];
const STRING_OR_COMMENT = /"""(?:[^\\]|\\[^])*?"{3,5}|'''[^]*?'{3,5}|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|#[^\n]*/g;
/** The settings without the text of strings, comments, lists and braces within braces. What remains are names, and a line begins with a bracket only where a table does. */
function outline(text) {
  const plain = text.replace(STRING_OR_COMMENT, (token) => /^(["'])(?:mcp_servers|astwerk)\1$/.test(token) ? token.slice(1, -1) : token[0] === "#" ? "" : "0");
  let open = "", last = "";
  return plain.replace(/[=[\]{}]|[^=[\]{}]+/g, (part) => {
    const before = open;
    if (part === "{" || (part === "[" && (open || last === "="))) open += part;
    else if (part === "]" || part === "}") open = open.slice(0, -1);
    if (part.trim()) last = part;
    if (![before, open].every((each) => !each || each === "{")) return "";
    // Braces may go on over several lines. None of those stands for itself.
    return before && open ? part.replaceAll("\n", " ") : part;
  });
}
const invalid = () => { throw new SyntaxError(); };

function decode(quoted) {
  if (quoted.startsWith("'")) return quoted.slice(1, -1);
  if (quoted.startsWith('"""')) {
    // The AppImage shell command contains newlines and quotes, including a
    // final quote immediately before the three closing quotes.
    const body = quoted.slice(3, -3).replace(/^\n/, "");
    quoted = '"' + body.replace(/\\.|["\n\t]/g, token => token.length === 2 ? token : JSON.stringify(token).slice(1, -1)) + '"';
  }
  const value = JSON.parse(quoted.replace(/\\(?:U([0-9a-fA-F]{8})|.)/g, (original, hex) => {
    if (!hex) return original;
    const point = Number.parseInt(hex, 16);
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) invalid();
    return JSON.stringify(String.fromCodePoint(point)).slice(1, -1);
  }));
  if (!value.isWellFormed()) invalid();
  return value;
}

function readEntry(text) {
  let at = 0;
  const take = pattern => {
    pattern.lastIndex = at;
    const token = pattern.exec(text);
    if (token) at = pattern.lastIndex;
    return token;
  };
  function quoted() {
    const token = take(/"""(?:[^"\\]|\\.|"(?!""))*"{3,5}|"(?!"")(?:[^"\\\n]|\\.)*"|'[^'\n]*'/y);
    if (!token) invalid();
    return decode(token[0]);
  }
  function args() {
    if (!take(/\[[ \t\n]*/y)) invalid();
    const values = [];
    while (!take(/\]/y)) {
      values.push(quoted());
      if (!take(/[ \t\n]*(?:,[ \t\n]*|(?=\]))/y)) invalid();
    }
    return values;
  }
  const fields = new Map(), env = new Map(), tables = new Set(), tools = new Map();
  let target = fields, known = /^(?:command|args)$/;
  while (at < text.length) {
    if (take(/[ \t]*\n/y)) continue;
    const [, table] = take(/\[mcp_servers\.astwerk\.(env|tools\.[\w-]+)\][ \t]*\n/y) ?? [];
    if (table) {
      if (tables.has(table)) invalid();
      tables.add(table);
      // "Allow and don't ask me again" ends up below tools. It changes nothing about what Codex starts.
      [target, known] = table === "env" ? [env, /^/] : [new Map(), /^approval_mode$/];
      if (target !== env) tools.set(table.slice("tools.".length), target);
      continue;
    }
    const field = take(/([A-Za-z_][A-Za-z_0-9]*)[ \t]*=[ \t]*/y)?.[1];
    if (!field || target.has(field) || !known.test(field)) invalid();
    target.set(field, target === fields && field === "args" ? args() : quoted());
    if (!take(/[ \t]*(?:\n|$)/y)) invalid();
  }
  if (!fields.has("command")) invalid();
  return { command: fields.get("command"), args: fields.get("args") ?? [], env: Object.fromEntries(env),
    tools: Object.fromEntries([...tools].filter(([, own]) => own.size).map(([name, own]) => [name, own.get("approval_mode")])) };
}

const textOf = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes ?? new Uint8Array());
export function codexSettings(bytes) {
  const text = textOf(bytes);
  const match = SECTION.exec(text), rest = match ? text.slice(0, match.index) + text.slice(match.index + match[0].length) : text;
  const names = outline(rest);
  if (OTHER.some((form) => form.test(names))) invalid();
  return { entry: match ? readEntry(match[1].replaceAll("\r\n", "\n")) : null, rest: rest.trim() };
}
/** The settings with these tools allowed in the entry as well: { name: approval mode }. */
export function allowTools(bytes, tools) {
  const text = textOf(bytes), { index, 0: entry } = SECTION.exec(text), rest = text.slice(index + entry.length);
  const tables = Object.entries(tools).map(([name, mode]) => `\n[mcp_servers.astwerk.tools.${name}]\napproval_mode = ${JSON.stringify(mode)}\n`);
  return Buffer.from(`${text.slice(0, index)}${entry.trimEnd()}\n${tables.join("")}${rest && "\n"}${rest}`);
}
