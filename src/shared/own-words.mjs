// What Astwerk itself has to say to an AI application stands in tags that begin
// with "astwerk-", and the application is told to follow it. So nothing anybody
// has stored may arrive with such a tag, nor with something that only looks
// like one: a blank or an invisible sign in between, a letter of another
// alphabet, or the line break of a text that travels inside of JSON.

export const invisible = /[\p{Default_Ignorable_Code_Point}\p{Cc}\u2800\u{1D159}]/u;
const unseen = sign => invisible.test(sign) || /[\s\p{M}]/u.test(sign);
const ESCAPED = /\\+(?:[nrtbf]|u[0-9a-f]{4}|[\u0000-\u001f])/iy, DASH = /[\p{Pd}−]/u, SLASH = /[/⁄∕⧸╱]/u;
/** Signs that look like a letter of ours and are none. Whatever is only another form of one, such as a bold, a wide or an accented letter, normalizing takes care of. */
const ALIKE = Object.fromEntries(Object.entries({ a: "аαɑ", e: "еҽ", g: "ɡ", i: "іι", k: "кκ", n: "ո", o: "оοօ", r: "г", s: "ѕꜱ", t: "тτ", u: "υս", w: "ѡԝᴡ" }).flatMap(([letter, signs]) => Array.from(signs, (sign) => [sign, letter])));
/** What a sign is read as. One sign may stand for two letters, as in "ﬆ". */
const plain = (sign) => Array.from(sign.normalize("NFKD").toLowerCase().normalize("NFKD")).filter((letter) => !unseen(letter)).map((letter) => (DASH.test(letter) ? "-" : SLASH.test(letter) ? "/" : ALIKE[letter] ?? letter));

/** End of the reserved prefix after an opening or closing bracket, or zero. */
function goesOn(text, at, name) {
  let known = 0, closing = false;
  while (at < text.length) {
    const sign = String.fromCodePoint(text.codePointAt(at));
    ESCAPED.lastIndex = at;
    const [escaped] = (sign === "\\" && ESCAPED.exec(text)) || [];
    at += escaped?.length ?? sign.length;
    for (const letter of escaped || unseen(sign) ? [] : plain(sign)) {
      if (letter === "/" && !known && !closing) closing = true;
      else if (letter !== name[known]) return 0;
      else if (++known === name.length) return at;
    }
  }
  return 0;
}
/** A text inside a frame of tags, which it can neither end nor begin itself. */
export const framed = (text, ...tags) => text.replace(/[<＜﹤]/g, (sign, at, whole) => (tags.some((tag) => goesOn(whole, at + 1, tag)) ? "‹" : sign));

const OWN = "astwerk-";
/** External skill resources must stay byte-for-byte unchanged. */
export function hasReservedTag(text) {
  for (const match of text.matchAll(/[<＜﹤]/g)) if (goesOn(text, match.index + 1, OWN)) return true;
  return false;
}
/**
 * On its way out such a text has another bracket, and on its way back it is
 * what it was. The other bracket itself is doubled, so that the two can be told
 * apart.
 */
const encoded = signs => "‹".repeat(2 * signs.length - Number(!signs.endsWith("‹")));
export const foreign = text => text.replace(/‹+[<＜﹤]?|[<＜﹤]/g, (signs, at, whole) => goesOn(whole, at + signs.length, OWN) ? encoded(signs) : signs);
export const original = text => text.replace(/‹+/g, (signs, at, whole) => !goesOn(whole, at + signs.length, OWN) ? signs
  : "‹".repeat(Math.floor(signs.length / 2)) + (signs.length % 2 ? "<" : ""));
/**
 * The ordinary encoder will see all complete tags in the answer. Only the
 * last run of brackets on a page can introduce a prefix that ends beyond it.
 * Encode that run here, keeping every offset in the original UTF-16 text.
 */
export function protectPage(text, start, end) {
  const part = text.slice(start, end);
  if (end >= text.length) return part;
  const last = Math.max(part.lastIndexOf("<"), part.lastIndexOf("＜"), part.lastIndexOf("﹤"), part.lastIndexOf("‹"));
  if (last < 0) return part;
  let after = start + last + 1;
  if (part[last] === "‹") {
    while (text[after] === "‹") after++;
    if (/[<＜﹤]/.test(text[after])) after++;
  }
  if (goesOn(text, after, OWN) <= end) return part;
  let first = last;
  while (part[first - 1] === "‹") first--;
  return part.slice(0, first) + encoded(part.slice(first, last + 1)) + part.slice(last + 1);
}
/** Something Astwerk itself says. What it quotes can neither end the frame nor begin another. */
export const signed = (text, tag) => `<${OWN}${tag}>\n${foreign(text.trim())}\n</${OWN}${tag}>`;
