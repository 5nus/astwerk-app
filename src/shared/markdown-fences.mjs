// Markdown block fences. A closing line may be longer than the opening
// line, but has the same marker and nothing else on it.
export const FENCE = /^ {0,3}(`{3,}|~{3,})/;
export function closesFence(line, fence) {
  const match = FENCE.exec(line);
  return !!match && match[1].startsWith(fence) && !line.slice(match[0].length).trim();
}

/** One state per block, consulted once for every line including the delimiters. */
export function insideFence() {
  let open;
  return line => {
    if (!open) return !!(open = FENCE.exec(line)?.[1]);
    if (closesFence(line, open)) open = null;
    return true;
  };
}

/** Pairs of equal-length backtick runs, in source order. A closing run
 * must be complete. An escaped opening backtick is literal. */
export function* codeSpans(text) {
  if (!text.includes("`")) return;
  const ticks = [], previous = new Map();
  for (const { 0: mark, index } of text.matchAll(/`+/g)) {
    const length = mark.length, here = { index, length };
    const earlier = previous.get(length);
    if (earlier) earlier.end = index + length;
    previous.set(length, here);
    ticks.push(here);
  }
  let until = 0;
  for (const { index, length, end } of ticks) {
    if (!end || index < until) continue;
    let slashes = 0;
    while (text[index - slashes - 1] === "\\") slashes++;
    if (slashes % 2) continue;
    yield [index, end, length];
    until = end;
  }
}

export function replaceCode(text, replace) {
  let out = "", start = 0;
  for (const [at, end, length] of codeSpans(text)) {
    out += text.slice(start, at) + replace(text.slice(at + length, end - length));
    start = end;
  }
  return start ? out + text.slice(start) : text;
}

/** For full-text scans, a fence in a block quote ends with that quote.
 * Lines include no newline. An empty line outside a quote starts a new block. */
export function quotedFences() {
  let open, depth = 0;
  return line => {
    if (depth && !line.trim()) { depth = 0; open = null; }
    let rest = line, count = 0;
    while ((!open || count < depth) && /^ {0,3}>/.test(rest)) {
      rest = rest.replace(/^ {0,3}> ?/, "");
      count++;
    }
    if (open) {
      if (closesFence(rest, open)) { open = null; depth = 0; }
      return true;
    }
    open = FENCE.exec(rest)?.[1];
    if (open) depth = count;
    return !!open;
  };
}

/** Treat CRLF as one delimiter. Offsets refer to the unmodified text. */
export function mapLines(text, change) {
  return text.replace(/([^\r\n]*)(\r\n|[\r\n]|$)/g, (_, line, end, at) => change(line, at) + end);
}

/** Strip link destinations in excerpts. Each incomplete label is visited
 * once. If a target has no closing parenthesis, none of the rest can close. */
export function linkLabels(text, { nested = false } = {}) {
  if (!text.includes("](")) return text;
  let out = "", start = 0, label = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "[" && (!nested || label < 0)) label = i;
    if (text[i] === "\n") label = -1;
    if (text[i] !== "]") continue;
    if (label >= 0 && text[i + 1] === "(") {
      const end = text.indexOf(")", i + 2);
      if (end < 0) break;
      out += text.slice(start, text[label - 1] === "!" ? label - 1 : label) + text.slice(label + 1, i);
      start = end + 1;
      i = end;
    }
    label = -1;
  }
  return out + text.slice(start);
}
