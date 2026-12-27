// Recognize only the stdio entry emitted by "codex mcp add". Keep unrelated
// TOML byte-for-byte, and never infer a command from a subset of its arguments.
const SECTION = /^\[mcp_servers\.astwerk\][ \t]*\r?\n([\s\S]*?)(?=^[ \t]*\[(?!mcp_servers\.astwerk\.)|(?![\s\S]))/m;
const OTHER = /^[ \t]*\[[ \t]*["']?mcp_servers["']?[ \t]*\.[ \t]*["']?astwerk["']?[ \t]*[.\]]/m;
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
  let at = 0, environment = false;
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
  const fields = new Map(), env = new Map();
  while (at < text.length) {
    if (take(/[ \t]*\n/y)) continue;
    if (!environment && take(/\[mcp_servers\.astwerk\.env\][ \t]*\n/y)) {
      environment = true;
      continue;
    }
    const field = take(/([A-Za-z_][A-Za-z_0-9]*)[ \t]*=[ \t]*/y)?.[1];
    const target = environment ? env : fields;
    if (!field || target.has(field) || (!environment && !["command", "args"].includes(field))) invalid();
    target.set(field, !environment && field === "args" ? args() : quoted());
    if (!take(/[ \t]*(?:\n|$)/y)) invalid();
  }
  if (!fields.has("command")) invalid();
  return { command: fields.get("command"), args: fields.get("args") ?? [], env: Object.fromEntries(env) };
}

export function codexSettings(bytes) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes ?? new Uint8Array());
  const match = SECTION.exec(text), rest = match ? text.slice(0, match.index) + text.slice(match.index + match[0].length) : text;
  if (OTHER.test(rest)) invalid();
  return { entry: match ? readEntry(match[1].replaceAll("\r\n", "\n")) : null, rest: rest.trim() };
}
