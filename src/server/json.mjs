// What someone else's JSON may cost the shared web app. A file full of `{},`
// takes about 40 bytes of memory per byte, so its values are counted before it
// is parsed, and a file that is only stored is checked without building any.
import { UserError } from "./errors.mjs";

const MAX_VALUES = 1_000_000;
const [QUOTE, BACKSLASH, COMMA, BRACKET, BRACE] = Array.from('"\\,[{', (sign) => sign.charCodeAt(0));

/** Counts `{`, `[` and `,` outside of texts; every value but the first has one of them before it. */
export function checkJsonValues(bytes, max = MAX_VALUES) {
  let count = 0;
  for (let at = 0; at < bytes.length; at++) {
    const byte = bytes[at];
    if (byte === QUOTE) {
      for (let escaped = true; escaped;) {
        at = bytes.indexOf(QUOTE, at + 1);
        if (at < 0) return;
        escaped = false;
        for (let before = at - 1; bytes[before] === BACKSLASH; before--) escaped = !escaped;
      }
    } else if ((byte === COMMA || byte === BRACKET || byte === BRACE) && ++count > max)
      throw new UserError("Die Datei enthält zu viele einzelne Werte für einen Import in der Web-App.", 413);
  }
}

// Texts go by in runs, so that a long one does not become one long match.
const TOKEN = { space: /[ \t\n\r]*/y, run: /[^"\\\x00-\x1f]{1,65536}|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/y, scalar: /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y };

/** Ordinary JSON follows JSON.parse. Configuration needs unambiguous keys
 * as well, including keys written with different Unicode escapes. */
export function isJson(text, uniqueKeys = false) {
  let at = 0, depth = 0;
  const keys = uniqueKeys && [];
  // One bit per level says whether it is an object, so a file of brackets needs a fraction of its size.
  let levels = new Uint8Array(1024);
  const take = (pattern) => { pattern.lastIndex = at; const found = pattern.test(text); if (found) at = pattern.lastIndex; return found; };
  const sign = (wanted) => { take(TOKEN.space); return text[at] === wanted && !!++at; };
  const string = () => { if (!sign('"')) return false; while (take(TOKEN.run)); return text[at++] === '"'; };
  const key = () => {
    const start = at;
    if (!string()) return false;
    if (keys) {
      const name = JSON.parse(text.slice(start, at)), seen = keys[depth - 1];
      if (seen.has(name)) return false;
      seen.add(name);
    }
    return sign(":");
  };
  const inObject = () => !!(levels[(depth - 1) >> 3] & (1 << ((depth - 1) & 7)));
  const enter = (object) => {
    if (depth >> 3 === levels.length) { const more = new Uint8Array(levels.length * 2); more.set(levels); levels = more; }
    const bit = 1 << (depth & 7);
    if (object) levels[depth >> 3] |= bit; else levels[depth >> 3] &= ~bit;
    if (keys && object) keys[depth] = new Set();
    depth++;
  };
  for (;;) {
    const object = sign("{");
    if (object || sign("[")) {
      if (!sign(object ? "}" : "]")) {
        enter(object);
        if (object && !key()) return false;
        continue;
      }
    } else if (text[at] === '"' ? !string() : !take(TOKEN.scalar)) return false;
    // After a value: close what ends here, or go on with the next one.
    while (depth && sign(inObject() ? "}" : "]")) depth--;
    if (keys) keys.length = depth;
    if (!depth) { take(TOKEN.space); return at === text.length; }
    if (!sign(",") || (inObject() && !key())) return false;
  }
}

/** Rewriting a client's JSON must not silently round an ID, turn a number
 * into null or let the last of two permissions win. */
export function parseSettings(text) {
  if (!isJson(text, true)) throw new SyntaxError();
  return JSON.parse(text, (_, value) => {
    if (typeof value === "number" && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) throw new SyntaxError();
    return value;
  });
}
