// The cover of an entry on a shelf: its picture, or how its text begins. It is
// only made when it comes into view.
import { api } from "./api.js";
import { fill, html } from "./dom.js";
import { icon } from "./icons.js";
import { item, kindIcon, viewerKind } from "./model.js";
import { entryVisual, hydrate } from "./previews.js";
import { fileUrl } from "./signs.js";
import { plain } from "./text.js";

const SAMPLE = 850, WINDOW = { xlsx: "sheet=0&limit=4", table: "limit=4", docx: "limit=8", pptx: "limit=1" };
export const cover = (entry) => html`<span class="cover" data-preview="${entry.id}" aria-hidden="true">${icon(kindIcon(entry), 28)}</span>`;

// Each document may start a worker on the server: two at a time.
let busy = 0;
const queue = [];
async function inTurn(el, url) {
  while (busy >= 2) await new Promise((next) => queue.push(next));
  busy++;
  try { return el.isConnected ? await api("GET", url) : null; } finally { busy--; queue.shift()?.(); }
}
/** The beginning of a document as plain lines. Nothing in it is ever shown as markup. */
function linesOf({ sheet, header, blocks, slides }) {
  if (sheet) return [header?.slice(0, 4).join("    "), ...sheet.rows.map(({ cells }) => cells.slice(0, 4).map(({ value }) => value).join("    "))];
  return (blocks ?? slides?.[0]?.shapes.flatMap(({ paragraphs = [] }) => paragraphs) ?? []).slice(0, 8).map(({ runs = [] }) => runs.map(({ text }) => text).join(""));
}
/** On the large cover the headings of a text stand out. */
function typeset(el, text) {
  const lines = text.split(/\r?\n/).slice(0, 20).map((line) => [/^#{1,6}\s/.test(line) ? "strong" : "span", plain(line)]).filter(([, words]) => words);
  if (lines.length) fill(el, html`${lines.map(([tag, words]) => (tag === "strong" ? html`<strong>${words}</strong>` : html`<span>${words}</span>`))}`);
  else el.textContent = text;
}
async function show(el) {
  const entry = item(el.dataset.preview), kind = viewerKind(entry);
  if (!entry) return;
  const { id, file, mime = "", fileName = "", body } = entry, sample = (text, ...names) => { if (!text) return; el.classList.add("sample", ...names); el.textContent = text.slice(0, SAMPLE); };
  // What cannot be read keeps its sign; the viewer says why.
  if (WINDOW[kind]) { const doc = await inTurn(el, `/api/items/${id}/document?${WINDOW[kind]}`).catch(() => null); return doc && sample(linesOf(doc).filter(Boolean).join("\n").trim(), kind === "table" ? "xlsx" : kind); }
  if (file && (mime?.startsWith("text/") || mime === "application/json")) { const text = await api("GET", `/api/items/${id}/text`).catch(() => null); return sample(text?.text, ...(/\.[ct]sv$/i.test(fileName) ? ["xlsx"] : [])); }
  if (file && mime === "image/svg+xml") {
    // It is served closed off and stays a picture, never a part of the page.
    const img = Object.assign(new Image(), { alt: "", draggable: false, onload: () => el.replaceChildren(img) });
    img.src = fileUrl(entry);
  } else if (!file && body.trim() && (entry.kind === "document" || (entry.kind === "source" && !entry.url))) {
    sample(body);
    if (el.closest(".lib-peek")) typeset(el, body.slice(0, SAMPLE));
  } else { fill(el, entryVisual(entry, icon(kindIcon(entry), 32))); hydrate(el); }
}
/** Watches covers inside `root` with observe(el); disconnect() ends it. */
export function observeCovers(root) {
  const observer = new IntersectionObserver((seen) => {
    for (const { target, isIntersecting } of seen) if (isIntersecting) { observer.unobserve(target); if (target.isConnected) show(target); }
  }, { root });
  return observer;
}
