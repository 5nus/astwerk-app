// What the reader of a PDF asks for: its pages and outline, the text and its
// place on a page, and pages as pictures. Nothing a PDF names is run or loaded.
import { fileURLToPath } from "node:url";
import { missing } from "./errors.mjs";
import { openPdf } from "./file-text.mjs";
import { alpha } from "./limits.mjs";
import { outward } from "./office-model.mjs";
import { SIDE, drawing, webp } from "./pictures.mjs";
import { placesOf, searchable } from "../shared/quote.js";

const PAGES = 2000, BOOKMARKS = 500, DEEPEST = 6, SEARCHED = 5_000_000, MARKS = 300, RUNS = 6000, SIGNS = 100_000, PIXELS = alpha() ? 1_500_000 : 8_000_000;
const round = (value, places) => Math.round(value * places) / places;

/** Opens a PDF for all of this. Fonts and decoders it does not bring along come from the package. */
export function openPages(bytes) {
  // pdf.js insists on a slash at the end, on Windows as well.
  const folder = (name) => fileURLToPath(new URL(`../../${name}`, import.meta.resolve("pdfjs-dist/legacy/build/pdf.mjs"))) + "/";
  return openPdf(bytes, { standardFontDataUrl: folder("standard_fonts"), wasmUrl: folder("wasm") });
}
/** Runs `read` on pages from the first on, until it answers false. */
async function eachPage(document, read) {
  for (let number = 1; number <= Math.min(document.numPages, PAGES); number++) {
    const page = await document.getPage(number), more = await read(page, number);
    page.cleanup();
    if (more === false) break;
  }
}

// ── The document ────────────────────────────────────────────

function dateOf(value) {
  const [, year, ...rest] = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(value ?? "") ?? [];
  const [month = "01", day = "01", hour = "00", minute = "00", second = "00"] = rest;
  return year && `${year}-${month}-${day}T${hour}:${minute}:${second}`;
}
async function outlineOf(document) {
  let count = 0;
  const pageOf = async (target) => {
    try {
      const [page] = (typeof target === "string" ? await document.getDestination(target) : target) ?? [];
      return typeof page === "number" ? page + 1 : page ? (await document.getPageIndex(page)) + 1 : null;
    } catch { return null; } // a bookmark that leads nowhere keeps its title
  };
  const read = async (entries, depth) => {
    const list = [];
    for (const { title = "", dest, url, items } of entries ?? []) {
      if (++count > BOOKMARKS || depth > DEEPEST) break;
      list.push({ title, page: await pageOf(dest), ...(outward(url) && { url }), children: await read(items, depth + 1) });
    }
    return list;
  };
  return read(await document.getOutline().catch(() => null), 0);
}
export async function modelOf(document) {
  const pages = [], { info = {} } = (await document.getMetadata().catch(() => null)) ?? {};
  await eachPage(document, (page, number) => { const { width, height } = page.getViewport({ scale: 1 }); pages.push({ number, width: round(width, 100), height: round(height, 100) }); });
  const properties = { title: info.Title, creator: info.Author, subject: info.Subject, keywords: info.Keywords, created: dateOf(info.CreationDate), modified: dateOf(info.ModDate), producer: info.Producer };
  return { kind: "pdf", pageCount: document.numPages, pages, truncated: document.numPages > PAGES, properties: Object.fromEntries(Object.entries(properties).filter(([, value]) => value)), outline: await outlineOf(document) };
}

// ── Text ────────────────────────────────────────────────────

/** The text of every page as it is searched. */
export async function textsOf(document) {
  const texts = [];
  let size = 0;
  await eachPage(document, async (page) => {
    const { items } = await page.getTextContent();
    size += texts.at(texts.push(searchable(items.map(({ str = "", hasEOL }) => str + (hasEOL ? "\n" : "")).join(""))) - 1).length;
    return size < SEARCHED;
  });
  return { pageCount: document.numPages, texts };
}

/** How wide the beginning of a text is, in the font it stands in; counted in signs where nothing can be drawn. */
async function measure() {
  const context = await drawing().then(({ createCanvas }) => createCanvas(1, 1).getContext("2d"), () => null);
  return (text, family) => {
    if (!context) return text.length;
    context.font = `100px ${family}`;
    return context.measureText(text).width;
  };
}
/** The box of a part of a run, from the shares `start` and `end` of its width, as shares of the page: [x, y, width, height]. */
function boxOf({ transform: [a, b, c, d, x, y], width, height }, view, start = 0, end = 1) {
  const along = Math.hypot(a, b) || 1, up = Math.hypot(c, d) || 1, high = height || up, within = (value) => Math.max(0, Math.min(1, value));
  const corners = [[start, -0.22], [end, -0.22], [end, 0.86], [start, 0.86]].map(([share, rise]) => view.convertToViewportPoint(x + (a / along) * share * width + (c / up) * rise * high, y + (b / along) * share * width + (d / up) * rise * high));
  const xs = corners.map(([at]) => within(at / view.width)), ys = corners.map(([, at]) => within(at / view.height)), left = Math.min(...xs), top = Math.min(...ys);
  return [left, top, Math.max(...xs) - left, Math.max(...ys) - top].map((value) => round(value, 10_000));
}

/** Where `query` stands on these pages: the box of every match, in reading order. */
export async function marksOf(document, { query, pages }) {
  const widthOf = await measure(), found = [];
  for (const number of searchable(query) ? pages : []) {
    if (number > document.numPages) continue;
    const page = await document.getPage(number), view = page.getViewport({ scale: 1 }), { items, styles } = await page.getTextContent(), runs = [], rects = [];
    let text = "";
    for (const item of items) {
      if (item.str) runs.push({ item, at: text.length });
      text += (item.str ?? "") + (item.hasEOL ? "\n" : "");
    }
    for (const [start, end] of placesOf(text, query)) {
      if (rects.length >= MARKS) break;
      for (const { item, at } of runs) {
        const { str, fontName } = item, first = Math.max(0, start - at), last = Math.min(str.length, end - at), family = styles[fontName]?.fontFamily ?? "sans-serif";
        if (last <= first) continue;
        const whole = widthOf(str, family), share = (n) => (whole ? widthOf(str.slice(0, n), family) / whole : n / str.length);
        rects.push(boxOf(item, view, share(first), share(last)));
      }
    }
    found.push({ page: number, rects });
    page.cleanup();
  }
  return found;
}

async function pageOf(document, number) {
  if (number > document.numPages) throw missing("Diese Seite gibt es nicht.");
  return document.getPage(number);
}
/** The runs of text on a page with their places, so that a passage can be selected on its picture. */
export async function layerOf(document, { page: number }) {
  const page = await pageOf(document, number), view = page.getViewport({ scale: 1 }), { items } = await page.getTextContent(), runs = [];
  let signs = 0, truncated = false;
  for (const item of items) {
    const { str, hasEOL } = item;
    // Without text an item can still end a line.
    if (!str) { if (hasEOL && runs.length) runs.at(-1).end = true; continue; }
    if (runs.length >= RUNS || signs + str.length > SIGNS) { truncated = true; break; }
    signs += str.length;
    runs.push({ text: str, box: boxOf(item, view), ...(hasEOL && { end: true }) });
  }
  page.cleanup();
  return { page: number, runs, truncated };
}

// ── Pictures ────────────────────────────────────────────────

export async function pictureOf(document, { page: number, width }) {
  const { createCanvas } = await drawing();
  if (number > document.numPages) throw missing(`Das PDF hat ${document.numPages} Seiten.`);
  const page = await document.getPage(number), full = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: Math.min(width / full.width, Math.sqrt(PIXELS / (full.width * full.height)), SIDE / full.height) });
  const canvas = createCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height))), canvasContext = canvas.getContext("2d");
  canvasContext.fillStyle = "#ffffff";
  canvasContext.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext, viewport, annotationMode: 1 }).promise;
  page.cleanup();
  return webp(canvas);
}
