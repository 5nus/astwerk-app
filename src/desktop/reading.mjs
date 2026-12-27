// Separate from the normal window. This protocol only serves escaped text
// and links to other pages of the reader. It has no path to the board API.
import { backupKeeper } from "../server/backups-api.mjs";
import { HOST } from "./bridge.mjs";
import { isGerman, messageOf } from "./recovery.mjs";

const escape = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const headers = {
  "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
};
const page = (say, body, status = 200) => new Response(`<!doctype html><html lang="${say("de", "en")}"><meta charset="utf-8">
<title>Astwerk · ${say("Nur lesen", "Read only")}</title><style>
:root{color-scheme:light dark;font:16px/1.55 system-ui;overflow-wrap:anywhere}
body{margin:2rem auto;padding:0 1.25rem;max-width:52rem}nav{border-bottom:1px solid #8886;padding-bottom:1rem}
h1{font-size:1.55rem}h2{font-size:1.12rem}li{margin:.5rem 0}article{white-space:pre-wrap}
a{color:light-dark(#5432b9,#c4afff)}small{opacity:.8}
</style><nav><strong>Astwerk · ${say("Nur lesen", "Read only")}</strong><p>${say(`Der Datenträger ist voll. Hier kannst du Projekttexte lesen und kopieren.
Anhänge, Papierkorb und Bearbeitung sind nicht verfügbar. Für die Rettung starte Astwerk erneut.`, `The disk is full. Here you can read and copy the texts of your projects.
Attachments, trash and editing are not available. Start Astwerk again to rescue your data.`)}</p>
<a href="/">${say("Alle Projekte", "All projects")}</a></nav><main>${body}</main></html>`, { status, headers });

function render(say, { project, item, rows, more }) {
  const uri = project ? "/project/" + project.id : "/";
  const block = (name, value) => value ? `<h2>${name}</h2><article>${escape(value)}</article>` : "";
  if (item) return page(say, `<p><a href="${uri}">${escape(project.name)}</a></p><h1>${escape(item.title)}</h1>
    <article>${escape(item.body)}</article>${block(say("Adresse", "Address"), item.url)}${block(say("Dateiname", "File name"), item.file)}`);
  const link = project ? uri + "/item/" : "/project/";
  return page(say, `<h1>${project ? escape(project.name) : say("Projekte", "Projects")}</h1>
    ${project ? block("Vision", project.vision) + block(say("Kritzelblock", "Scratchpad"), project.scratchpad) + `<h2>${say("Einträge", "Entries")}</h2>` : ""}
    <ul>${rows.map(({ id, title }) => `<li><a href="${link}${id}">${escape(title)} <small>#${id}</small></a></li>`).join("")}</ul>
    ${more ? `<a href="${uri}?after=${rows.at(-1).id}">${say("Weitere anzeigen", "Show more")}</a>` : ""}`);
}

export function readingView(dir, locale = "de") {
  const keeper = backupKeeper({ dir }), say = (de, en) => (isGerman(locale) ? de : en);
  let expected;
  return { close: keeper.stop, async handle(request) {
    const url = new URL(request.url), origin = request.headers.get("origin");
    if (url.protocol !== "astwerk:" || url.host !== HOST || url.username || url.password || (origin && origin !== "astwerk://" + HOST))
      return new Response(null, { status: 403 });
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const route = /^\/(?:project\/([1-9]\d*)(?:\/item\/([1-9]\d*))?)?$/.exec(url.pathname);
    if (!route || (url.search && (route[2] || !/^\?after=[1-9]\d*$/.test(url.search)))) return new Response(null, { status: 404 });
    const project = Number(route[1] ?? 0), item = Number(route[2] ?? 0), after = Number(url.searchParams.get("after"));
    if (![project, item, after].every(Number.isSafeInteger)) return new Response(null, { status: 400 });
    try {
      const data = await keeper.ask("read", { project, item, after, expected });
      expected = data.stamp;
      return render(say, data);
    } catch (error) {
      return page(say, `<h1>${say("Lesen nicht möglich", "Reading is not possible")}</h1><p>${escape(await messageOf(error, locale))}</p>`, error.status ?? 500);
    }
  } };
}
