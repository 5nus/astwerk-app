// Small pictures of entries, served by Astwerk only: the preview image a web
// page names, and the picture or first page of an attached file. A list shows
// a small one, the closest zoom of the map a large one that loads only there.
// Until a picture is here, and when there is none, the sign of the kind stays.
// What is known holds for this page view, so drawing again asks nothing again.
import { api } from "./api.js";
import { downloadUrl, fetchLinks, publicView } from "./config.js";
import { $$, html } from "./dom.js";
import { t } from "./i18n.js";
import { domain } from "./text.js";

const PICTURE = /^(image\/(png|jpeg|webp|gif)|application\/pdf)$/, SMALL = 160, LARGE = 320, AT_ONCE = 3, SETTLED = 250;
/** key → { image, description, small, large }; `image` is null when there is none, the last two say which size has loaded: that one shows at once when it is drawn again. */
const known = new Map(), asked = new Set(), waiting = [];
let running = 0;

/** A source whose page Astwerk can look at. */
export const isWebSource = (entry) => entry?.kind === "source" && /^https?:\/\/\S+$/i.test(entry.url ?? "");
/** The site shown beside the title of a source, or "". */
export const sourceDomain = (entry) => (isWebSource(entry) ? domain(entry.url) : "");
const isPicture = ({ file, mime }) => !!file && PICTURE.test(mime ?? "");
const keyOf = (entry) => `${entry.id} ${isPicture(entry) ? entry.file : entry.url}`;
/** Marks where the description of a page appears once it is known: data-src-desc="…". */
export const descriptionKey = (entry) => (isWebSource(entry) ? keyOf(entry) : "");
export const sourceDescription = (entry) => (isWebSource(entry) && known.get(keyOf(entry))?.description) || "";

const picture = (url, key, large, attribute) => html`<img ${attribute}="${downloadUrl(`${url}?width=${large ? LARGE : SMALL}`)}" alt="" decoding="async" draggable="false" data-src-img="${key}">`;
function thumb(entry, sign, large) {
  const file = isPicture(entry), key = keyOf(entry), at = known.get(key), ready = at?.[large ? "large" : "small"];
  const frame = (content, name, more) => html`<span class="src-thumb${large && " big"}${name}" ${more}>${content}</span>`, none = large ? frame(sign) : sign;
  if (publicView || at?.image === null || !(file || (fetchLinks && isWebSource(entry)))) return none;
  const attribute = ready ? "src" : large ? "data-lazy" : file ? "data-thumb" : "src";
  if (file || at) return frame(html`${sign}${picture(file ? `/api/items/${entry.id}/preview` : at.image, key, large, attribute)}`, ready && " loaded");
  ask(entry.id, key);
  return frame(sign, "", html`data-src-key="${key}"`);
}
/** The sign before a title, with a small picture over it as soon as there is one. */
export const entryLead = (entry, sign) => thumb(entry, sign, false);
/** The large picture of a card, or its sign on a quiet ground. */
export const entryVisual = (entry, sign) => thumb(entry, sign, true);

// Multiple redraws can schedule the same image before the first timer fires.
const load = (images, name) => { for (const img of images) if (img.dataset[name]) { img.src = img.dataset[name]; delete img.dataset[name]; } };
/** The first page of a document costs a worker: small pictures load once the map stands. */
export function loadThumbnails(stage) {
  const images = $$("img[data-thumb]", stage);
  if (images.length) setTimeout(() => load(images.filter((img) => img.isConnected && !img.closest(".departing")), "thumb"), SETTLED);
}
/** Loads the large pictures inside `root`: the closest zoom has been reached. */
export const hydrate = (root) => load($$("img[data-lazy]", root), "lazy");

/** Passing a topic contacts none of its sites: only what is still there when the map has settled is asked for. */
function ask(id, key) {
  if (asked.has(key)) return;
  asked.add(key);
  setTimeout(() => { waiting.push([id, key]); next(); }, SETTLED);
}
function next() {
  while (running < AT_ONCE && waiting.length) {
    const [id, key] = waiting.shift();
    if (!$$(".src-thumb[data-src-key]").some(({ dataset }) => dataset.srcKey === key)) { asked.delete(key); continue; }
    running++;
    api("GET", `/api/items/${id}/link`).catch(() => null).then((page) => arrived(key, page)).finally(() => { running--; next(); });
  }
}
function arrived(key, page) {
  // A dead link says so instead of looking like a page without a description.
  const image = page?.image ?? null, description = page?.error && !page.blocked ? t("Page not reachable.") : page?.description ?? "";
  known.set(key, { image, description });
  if (image) for (const el of $$(".src-thumb[data-src-key]").filter(({ dataset }) => dataset.srcKey === key)) {
    const large = el.classList.contains("big"), close = !!el.closest('.cover, .world[data-level="detail"]');
    el.insertAdjacentHTML("beforeend", picture(image, key, large, large && !close ? "data-lazy" : "src"));
  }
  if (description) for (const el of $$("[data-src-desc]")) if (el.dataset.srcDesc === key && !el.textContent.trim()) el.textContent = description;
}
for (const [event, answer] of Object.entries({
  load(img, key) { img.parentElement?.classList.add("loaded"); known.set(key, { ...known.get(key), [img.closest(".big") ? "large" : "small"]: true }); },
  error(img, key) { known.set(key, { ...known.get(key), image: null }); img.parentElement?.classList.remove("loaded"); img.remove(); },
})) globalThis.document?.addEventListener(event, ({ target }) => { if (target.matches?.("img[data-src-img]")) answer(target, target.dataset.srcImg); }, true);
