// The preview of a web source: title, domain, description and picture. The
// server fetches them, because the browser may not, and keeps them for a while.
import { domainToUnicode } from "node:url";
import { cacheFile, readKept, writeCached } from "./cache.mjs";
import { UserError, missing } from "./errors.mjs";
import { once } from "./limiter.mjs";
import { MiB } from "./limits.mjs";
import { decodePage, headOf, plain } from "./page-head.mjs";
import { isPicture } from "./pictures.mjs";
import { readFile } from "./reader.mjs";
import { checkUrl, fetchWeb } from "./web-fetch.mjs";

const MINUTE = 60_000, FRESH = 7 * 24 * 60 * MINUTE, RETRY = 15 * MINUTE;
const domainOf = ({ hostname }) => domainToUnicode(hostname).replace(/^www\./, "") || hostname;

/** Fetches what is behind an address: { url, status, type, named, head }. `head` is what a page says about itself, null for anything else. */
export async function fetchPage(address) {
  const { url, status, headers, body } = await fetchWeb(address, { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", head: true }), type = (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  const isPage = type ? /^(text\/html|application\/xhtml\+xml)$/.test(type) : /<html/i.test(body.toString("latin1", 0, 1024));
  return { url, status, type, named: headers["content-disposition"], head: isPage && status < 400 ? headOf(decodePage({ headers, body })) : null };
}

function pagePreview({ title, lang, all, one, linked }, base) {
  const addressIn = (values) => values.values().map((value) => {
    const text = plain(value, Infinity), url = text && URL.canParse(text, base) ? new URL(text, base) : null;
    return /^https?:$/.test(url?.protocol) && url.href;
  }).find(Boolean) ?? null;
  return {
    title: one(300, "og:title", "twitter:title") ?? title ?? domainOf(base), description: one(1000, "og:description", "twitter:description", "description"), siteName: one(120, "og:site_name", "application-name"),
    imageUrl: addressIn([...["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"].flatMap((name) => all(name)), ...linked("image_src")]), imageAlt: one(300, "og:image:alt", "twitter:image:alt"),
    type: one(60, "og:type"), author: one(200, "author", "article:author"), published: one(40, "article:published_time", "date", "dc.date"), canonical: addressIn([...linked("canonical"), ...all("og:url")]), lang,
  };
}
/** Of a PDF, a picture or a download the name is the best title. */
function filePreview({ url, type, named }) {
  let name = /filename\*?=(?:UTF-8'')?["']?([^"';]+)/i.exec(named)?.[1] ?? url.pathname.split("/").findLast(Boolean);
  try { name = decodeURIComponent(name ?? domainOf(url)); } catch { /* stays encoded */ }
  return { title: name, description: null, imageUrl: /^image\/(png|jpeg|gif|webp)$/.test(type) ? url.href : null };
}

/** What a failure leaves is a preview too: the address, the domain and the reason. */
async function load(address) {
  const known = { url: address.href, domain: domainOf(address), fetchedAt: new Date().toISOString() };
  try {
    const page = await fetchPage(address), { url, status, type, head } = page, answered = { ...known, finalUrl: url.href, domain: domainOf(url), status, contentType: type || null };
    return { ...answered, ...(status >= 400 ? { error: `Die Seite antwortet mit HTTP ${status}.` } : head ? pagePreview(head, url) : filePreview(page)) };
  } catch (error) {
    // Too many at a time says nothing about this page.
    if (!(error instanceof UserError) || error.status === 503) throw error;
    // An internal address stays refused; anything else may work later.
    return { ...known, error: error.message, ...(error.status === 403 && { blocked: true }) };
  }
}

/** The preview of an address, kept for a week, a failure for a quarter of an hour. `refresh` asks again after a minute. */
export async function linkPreview(dir, value, refresh = false) {
  const address = checkUrl(value), file = cacheFile(dir, "links", address.href), kept = readKept(file);
  if (kept && Date.now() - Date.parse(kept.fetchedAt) < (refresh ? MINUTE : kept.error ? RETRY : FRESH)) return kept;
  return once(file, async () => {
    const preview = await load(address);
    writeCached(dir, file, JSON.stringify(preview));
    return preview;
  });
}

/** The picture a page shows for itself, as a small one of ours: { key, make }. */
export async function linkPicture(dir, value, width) {
  const { imageUrl } = await linkPreview(dir, value);
  if (!imageUrl) throw missing("Diese Quelle hat kein Vorschaubild.");
  const make = async () => {
    const { status, body } = await fetchWeb(imageUrl, { accept: "image/webp,image/png,image/jpeg,image/gif;q=0.8", limit: 8 * MiB });
    if (status >= 400) throw new UserError(`Das Vorschaubild ist nicht verfügbar (HTTP ${status}).`, 502);
    if (!isPicture(body, "vorschau")) throw new UserError("Das Vorschaubild ist kein unterstütztes Bild (PNG, JPEG, GIF, WebP).", 415);
    return readFile({ op: "picture", bytes: body, width }, dir);
  };
  return { key: `link-image:${imageUrl}:${width}`, make };
}
