// The small signs entries and projects wear wherever they are named: what it
// is, where it lies, who brought it and when.
import { downloadUrl } from "./config.js";
import { html, raw } from "./dom.js";
import { serverText, t } from "./i18n.js";
import { icon } from "./icons.js";
import { S, hueOf, isImage, isPdf, isTopic, kindIcon, kindName, trail } from "./model.js";
import { ago, domain, shortDate } from "./text.js";

const TURN = Math.PI * 2, two = (value) => Math.round(value * 100) / 100;

function ring(radius, seed, unrest) {
  const points = Array.from({ length: 40 }, (_, k) => {
    const a = (k * TURN) / 40, r = radius + unrest * (Math.sin(2 * a + seed) + .62 * Math.sin(3 * a - seed * 1.7) + .3 * Math.cos(5 * a + seed * 2.3));
    return `${two(12 + Math.cos(a) * r)} ${two(12 + Math.sin(a) * r)}`;
  });
  return `M${points.join("L")}Z`;
}
/** Growth rings drawn from the number of a project. No two projects share one, and each keeps its own. */
export function projectSign(id, size = 17) {
  const seed = id * 2.39996, hue = two((262 + (id - 1) * 137.508) % 360);
  return html`<svg class="project-sign" style="--h:${hue}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round"><path d="${ring(9.7, seed, .72)}" stroke-width="1.7"/><path d="${ring(5.9, seed + .7, .5)}" stroke-width="1.5" opacity=".72"/><circle cx="${two(12 + .9 * Math.cos(seed))}" cy="${two(12 + .9 * Math.sin(seed))}" r="1.9" fill="currentColor" stroke="none"/></svg>`;
}

/** The one folder of the app: topics in lists, and folders of projects. */
export const FOLDER = raw('<svg class="fold" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path class="fold-back" d="M2.5 6.2c0-1.1.9-2 2-2h4.6c.5 0 1 .2 1.4.6l1.3 1.3c.4.4.9.6 1.4.6h6.3c1.1 0 2 .9 2 2v1.1H2.5z"/><path class="fold-front" d="M2.5 9.1c0-.9.7-1.6 1.6-1.6h15.8c.9 0 1.6.7 1.6 1.6v8.7c0 1.1-.9 2-2 2H4.5c-1.1 0-2-.9-2-2z"/></svg>');

/** The thread is the wick: where an AI has left something nobody has looked at yet, its end burns. */
export const flame = raw('<svg class="flame" aria-hidden="true" viewBox="0 0 12 20"><path d="M6.3 0C6.9 4.4 10.2 7.9 10.2 13.1A4.2 5.4 0 0 1 1.8 13.1C1.8 9.2 4.1 7.6 5.1 4.6 5.6 3.1 6 1.7 6.3 0Z"/><path class="flame-heart" d="M6.1 9.2C6.6 11.1 7.9 12.3 7.9 14.6A1.9 2.7 0 0 1 4.1 14.6C4.1 12.7 5.6 11.4 6.1 9.2Z"/></svg>');

// Connected apps sign with "(MCP)". The other names are those the app itself offers for a pasted answer.
const CHAT = /\(MCP\)$|^(?:ChatGPT|Claude|Gemini|KI-Chat)$/;
/** Whether an AI brought an entry, or changed it and nobody has looked yet. */
export const byAI = ({ review, origin }) => !!review || CHAT.test(origin ?? "");
/** The AI behind an entry, by the name people know. The log names the one that changed somebody else's entry. */
export function author({ id, origin }) {
  const name = CHAT.test(origin ?? "") ? origin : S.data.activity?.find((entry) => entry.item === id && entry.actor !== "Du")?.actor;
  return name ? serverText(name) : t("AI");
}
/** A change nobody has seen counts from the change, everything else from its arrival. */
const cameAt = ({ review, updated, created }) => (review ? updated : created) ?? updated ?? "";
/** The latest entries of the connected AIs, newest first. */
export const brought = (limit) => S.data.items.filter((entry) => !isTopic(entry) && byAI(entry)).sort((a, b) => cameAt(b).localeCompare(cameAt(a))).slice(0, limit);

/** The kind of an entry, or a flame while nobody has looked at what an AI left there. */
export const sign = (entry, size = 17) => (entry.review ? html`<span class="sign lit" role="img" aria-label="${t("Unreviewed change")}" title="${t("Unreviewed change")}">${flame}</span>`
  : html`<span class="sign k-${entry.kind}" title="${kindName(entry)}">${icon(kindIcon(entry), size)}</span>`);
/** Who brought it and when; the person's own entries only say when. */
export function byline(entry) {
  const ai = byAI(entry), at = ai ? cameAt(entry) : entry.updated;
  return html`<span class="byline">${ai && html`<span class="by${entry.review ? " lit" : ""}">${author(entry)}</span> · `}<time>${Date.now() - Date.parse(at) < 864e5 ? ago(at) : shortDate(at)}</time></span>`;
}
/** Where it lies. The nearest topic is always readable, what is above it gives way. */
export function place(entry, name = "") {
  const above = trail(entry.parent), last = above.pop();
  return last && html`<span class="place ${name}" style="--h:${hueOf(last.id)}">${above.length > 0 && html`<span class="place-up">${above.map(({ title }) => title).join(" › ")}</span><span> › </span>`}<span class="place-in">${last.title}</span></span>`;
}
/** Where the file of an entry is. */
export const fileUrl = ({ file, mime, fileName }) => downloadUrl(`/files/${file}?type=${encodeURIComponent(mime ?? "")}&name=${encodeURIComponent(fileName ?? t("file"))}`);
/** An entry in a list of files: a web page by the first letter of its site. */
export const fileSign = (entry) => (entry.kind === "source" && entry.url ? html`<span class="ol-fav">${(domain(entry.url) || "?")[0].toUpperCase()}</span>`
  : html`<span class="ol-file k-${entry.kind}">${icon(isImage(entry) ? "image" : isPdf(entry) ? "pdf" : entry.file ? "file" : entry.kind === "note" ? "document" : entry.kind, 16)}</span>`);
/** What to say about an entry without words of its own: its file or its address. */
export const matter = ({ fileName, url }) => fileName ?? (url ? domain(url) : "");
