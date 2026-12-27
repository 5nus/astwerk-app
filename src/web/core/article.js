// The readable text of a captured page, as Markdown. The page is parsed into an
// inert document: no script runs, nothing is loaded. Only its text comes out,
// with every sign escaped that could start Markdown. Links keep web and mail
// addresses, pictures become their description.
import { safeUrl } from "./markdown.js";

const LONGEST = 200_000, PAGE = 4_000_000, DEEPEST = 60;
/** The headings that mark a saved article in the text of an entry, by language. */
export const ARTICLE_HEADINGS = { en: "Saved article", de: "Gespeicherter Artikel" };

const DROPPED = `script,style,noscript,template,iframe,frame,frameset,object,embed,applet,form,button,input,select,textarea,nav,aside,footer,dialog,svg,math,canvas,video,audio,source,track,link,meta,base,
  [hidden],[aria-hidden=true],[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=dialog],[role=search],[style*="display:none"],[style*="display: none"]`;
const CLUTTER = /(?:^|[-_\s])(?:nav|navbar|menu|sidebar|breadcrumbs?|comments?|share|sharing|social|advert(?:isement)?|ads?|promo|cookie|consent|banner|newsletter|subscribe|related|recommend(?:ed|ations)?|tracking|popup|modal|skip|toolbar|pagination)(?:$|[-_\s])/i;
const BLOCKS = new Set(`address article blockquote body caption center dd details div dl dt fieldset figcaption figure h1 h2 h3 h4 h5 h6 header hr li main ol p pre section summary table tbody td tfoot th thead tr ul`.split(" "));
const tagOf = (node) => (node.nodeType === 1 ? node.localName : ""), one = (text) => text.replace(/\s+/g, " ").trim(), lengthOf = (el) => one(el.textContent).length;

/** The element that holds the text: a marked one, or the one around the most running text. */
function heart(body) {
  let marked, longest = 250;
  for (const element of body.querySelectorAll("article, main, [role=main], [itemprop=articleBody]")) {
    const size = lengthOf(element);
    if (size > longest) { marked = element; longest = size; }
  }
  if (marked) return marked;
  const weight = new Map(), add = (el, value) => { if (el) weight.set(el, (weight.get(el) ?? 0) + value); };
  for (const part of body.querySelectorAll("p, pre, blockquote")) {
    const length = lengthOf(part);
    if (length >= 25) { add(part.parentElement, length); add(part.parentElement?.parentElement, length / 2); }
  }
  return [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? body;
}

const escaped = (text) => text.replace(/\s+/g, " ").replace(/[\\`*_[\]#>!|~<]/g, "\\$&");
/** Lines that do not turn into a list, a rule or a heading by what they start with. */
const lines = (text) => text.split("\n").map((line) => line.trim().replace(/^([-+])/, "\\$1").replace(/^(\d{1,9})([.)])(\s)/, "$1\\$2$3").replace(/^(={2,}|-{3,})/, "\\$1"))
  .filter(Boolean).flatMap((line) => line.match(/.{1,6000}(?:\s|$)|.{1,6000}/gu)).join("\n");

function link(el, base, inner) {
  const href = el.getAttribute("href");
  let url = null;
  try { url = href && !href.startsWith("#") ? safeUrl(new URL(href, base).href) : null; } catch { /* no address */ }
  return url && inner.trim() ? `[${inner.trim()}](${url.replace(/[()<>\s]/g, (sign) => `%${sign.charCodeAt(0).toString(16).padStart(2, "0")}`)})` : inner;
}
function inline(node, base, depth = 0) {
  if (depth > DEEPEST) return escaped(node.textContent);
  if (node.nodeType === 3) return escaped(node.data);
  const tag = tagOf(node);
  if (!tag) return "";
  if (tag === "br") return "\n";
  if (tag === "img") { const alt = node.getAttribute("alt")?.trim(); return alt ? ` \\[${escaped(alt)}\\] ` : ""; }
  const inner = Array.from(node.childNodes, (child) => inline(child, base, depth + 1)).join("");
  if (tag === "a") return link(node, base, inner);
  if (["code", "kbd", "samp"].includes(tag)) { const code = one(node.textContent); return code && !code.includes("`") ? `\`${code}\`` : escaped(code); }
  const mark = { strong: "**", b: "**", em: "*", i: "*" }[tag];
  return mark && inner.trim() ? `${mark}${inner.trim()}${mark}` : inner;
}

/** What one block element becomes; everything else is read for the blocks inside it. */
const WRITE = {
  pre(el) {
    const code = el.textContent.replace(/\n+$/, "");
    let longest = 2;
    for (const [run] of code.matchAll(/~+/g)) longest = Math.max(longest, run.length);
    const fence = "~".repeat(longest + 1);
    return code && `${fence}\n${code}\n${fence}`;
  },
  hr: () => "---",
  ul: (el, base, depth) => [...el.children].filter((child) => tagOf(child) === "li").map((child, k) => {
    const inner = blocks(child, base, depth + 1).join("\n"), marker = tagOf(el) === "ol" ? `${k + 1}. ` : "- ";
    return inner && marker + inner.replace(/\n/g, `\n${" ".repeat(marker.length)}`);
  }).filter(Boolean).join("\n"),
  blockquote: (el, base, depth) => { const inner = blocks(el, base, depth + 1).join("\n\n"); return inner && inner.split("\n").map((line) => `> ${line}`).join("\n"); },
  tr: (el, base) => Array.from(el.children, (cell) => one(inline(cell, base))).filter(Boolean).join(" · "),
  // The entry has headings of its own above the article.
  heading: (el, base) => { const text = one(inline(el, base)); return text && `${"#".repeat(Math.min(6, Number(el.localName[1]) + 2))} ${text}`; },
};
WRITE.ol = WRITE.ul;

function blocks(node, base, depth = 0) {
  if (depth > DEEPEST) return [lines(escaped(node.textContent))];
  const out = [];
  let run = "";
  const flush = () => { out.push(lines(run)); run = ""; };
  for (const child of node.childNodes) {
    const tag = tagOf(child);
    if (!BLOCKS.has(tag) && !(tag && child.querySelector("p,div,ul,ol,table,pre,blockquote,h1,h2,h3,h4,h5,h6"))) { run += inline(child, base); continue; }
    flush();
    const write = WRITE[/^h[1-6]$/.test(tag) ? "heading" : tag];
    if (write) out.push(write(child, base, depth));
    else for (const block of blocks(child, base, depth + 1)) out.push(block);
  }
  flush();
  return out.filter(Boolean);
}

/** The main text of a page as { markdown, words }; empty when there is none worth keeping. */
export function extractArticle(page, address) {
  const incomplete = { markdown: "", words: 0, incomplete: true };
  if (typeof page !== "string" || page.length > PAGE || page.includes("\0") || !page.isWellFormed()) return incomplete;
  let tags = 0;
  for (let at = page.indexOf("<"); at >= 0; at = page.indexOf("<", at + 1)) if (++tags > 40_000) return incomplete;
  const { body } = new DOMParser().parseFromString(page, "text/html");
  for (const el of body.querySelectorAll(DROPPED)) el.remove();
  for (const el of body.querySelectorAll("[class], [id]")) {
    // Never the frame of the page itself, however its theme names it.
    if (["main", "article"].includes(el.localName) || el.querySelector("article, main, h1")) continue;
    if (CLUTTER.test(`${el.getAttribute("class") ?? ""} ${el.id}`)) el.remove();
  }
  const markdown = blocks(heart(body), safeUrl(address) ?? "about:blank").join("\n\n");
  if (markdown.length > LONGEST) return incomplete;
  const words = markdown.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return words > 20 ? { markdown, words } : { markdown: "", words: 0 };
}
