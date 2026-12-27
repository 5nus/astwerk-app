// Previews and literature data from the web, and every way a page or an
// address could turn the app against its own computer.
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import zlib from "node:zlib";
import { png } from "./files.mjs";
import { sizeOf } from "../src/server/pictures.mjs";
import { headOf, plain } from "../src/server/page-head.mjs";
import { pageMetadata } from "../src/server/source-metadata.mjs";
import { checkUrl, fetchWeb, isPublic } from "../src/server/web-fetch.mjs";
import { startInstance } from "../tools/instance.mjs";

const PUBLIC = "93.184.215.14";
const listen = async (server) => { await new Promise((done) => server.listen(0, "127.0.0.1", done)); return `http://127.0.0.1:${server.address().port}`; };

// ── Addresses ───────────────────────────────────────────────

/** A hostile site behind public names. The guard stays on; only the connection itself is turned to a server here. `pinned` holds the addresses it was made to. */
async function site(t, answer, resolve = () => [PUBLIC]) {
  const server = answer instanceof net.Server ? answer : http.createServer(answer), sockets = new Set(), pinned = [], { request } = http;
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  await listen(server);
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  t.mock.method(dns, "lookup", async (host) => resolve(host).map((address) => ({ address, family: net.isIP(address) })));
  t.mock.method(http, "request", (url, { lookup, headers, ...options }) => {
    // Nobody listens for a failure yet, so the address must not be handed over at once.
    let early = true;
    lookup(url.hostname, {}, (_, address) => { assert.ok(!early); pinned.push(address); });
    early = false;
    return request({ ...options, headers: { ...headers, Host: url.host }, host: "127.0.0.1", port: server.address().port, path: url.pathname + url.search, lookup: undefined });
  });
  return pinned;
}

test("every way to write a local or internal address is refused before anything is connected", async (t) => {
  const request = t.mock.method(http, "request");
  t.mock.method(dns, "lookup", async () => [{ address: "::1", family: 6 }, { address: "127.0.0.1", family: 4 }]);
  for (const host of ["127.0.0.1", "127.1", "2130706433", "0x7f000001", "017700000001", "0177.0.0.1", "0.0.0.0", "0", "[::1]", "[::]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[0:0:0:0:0:ffff:a9fe:a9fe]", "[::127.0.0.1]", "[::a9fe:a9fe]", "[64:ff9b::a9fe:a9fe]", "[2002:7f00:1::]",
    "[fe80::1]", "[fc00::1]", "[fd00:ec2::254]", "[5f00::1]", "[3fff::1]", "169.254.169.254", "2852039166", "100.100.100.200", "168.63.129.16", "10.0.0.1", "192.168.1.1", "172.31.255.255", "localhost", "localhost.", "ip6-localhost", "127.0.0.1:80"]) await assert.rejects(fetchWeb(`http://${host}/`), { status: 403 }, host);
  for (const address of ["http://user@example.org/", "http://user:pw@example.org/", "http://example.org:8080/", "https://example.org:22/", "file:///etc/passwd", "ftp://example.org/", "data:text/html,x", "javascript:alert(1)", "//example.org/", "kein link", "", null]) await assert.rejects(fetchWeb(address), { status: 400 }, String(address));
  assert.equal(request.mock.callCount(), 0);
  assert.deepEqual(["8.8.8.8", "2606:4700:4700::1111", "kein", ""].map(isPublic), [true, true, false, false]);
  assert.equal(checkUrl(" https://example.org/a#teil ").href, "https://example.org/a");
});

test("a name is looked up once and only its checked addresses are connected to", async (t) => {
  let asked = 0;
  const pinned = await site(t, (_, res) => res.end("ok"), (host) => ({ "gemischt.example": [PUBLIC, "10.0.0.1"], "wechsel.example": [asked++ ? "127.0.0.1" : PUBLIC] }[host] ?? ["::ffff:192.168.0.1"]));
  assert.equal((await fetchWeb("http://wechsel.example/")).body.toString(), "ok");
  assert.deepEqual([asked, pinned], [1, [PUBLIC]]);
  // What the name answers the next time is checked like the first answer.
  for (const host of ["wechsel", "gemischt", "abgebildet"]) await assert.rejects(fetchWeb(`http://${host}.example/`), { status: 403 }, host);
});

test("redirects are checked like the first address, five at most, and nothing of their body is read", async (t) => {
  let hungUp;
  const closed = new Promise((done) => { hungUp = done; }), pinned = await site(t, (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://x");
    if (pathname === "/ziel") return res.end("da");
    res.writeHead(302, { Location: pathname === "/kreis" ? "/kreis" : searchParams.get("zu") });
    if (pathname !== "/endlos") return res.end();
    const more = setInterval(() => res.write(Buffer.alloc(65_536)), 5);
    res.once("close", () => { clearInterval(more); hungUp("closed"); });
  }, (host) => [host === "intern.example" ? "10.1.2.3" : PUBLIC]);
  for (const to of ["http://127.0.0.1/", "http://[::ffff:127.0.0.1]/", "//169.254.169.254/", "file:///etc/passwd", "http://a@example.org/", "http://example.org:6379/", "http://intern.example/"]) await assert.rejects(fetchWeb(`http://offen.example/?zu=${encodeURIComponent(to)}`), ({ status }) => [403, 502].includes(status), to);
  assert.equal(pinned.length, 7, "none of these was connected to");
  await assert.rejects(fetchWeb("http://offen.example/kreis"), /zu oft/);
  const { url, body } = await fetchWeb("http://offen.example/endlos?zu=/ziel");
  assert.deepEqual([url.href, body.toString(), await Promise.race([closed, new Promise((done) => setTimeout(done, 2000, "open"))])], ["http://offen.example/ziel", "da", "closed"]);
});

/** Addresses may be private here, as in the tests over HTTP. */
function privately(t) {
  Object.assign(process.env, { ASTWERK_ENV: "test", ASTWERK_LINK_PREVIEW_PRIVATE: "1" });
  t.after(() => { delete process.env.ASTWERK_LINK_PREVIEW_PRIVATE; });
}
test("an address without a route is an error, not the end of the app, and another address of the name is tried [B2]", async (t) => {
  privately(t);
  const base = await listen(http.createServer((_, res) => res.end("ok")).on("listening", function open() { t.after(() => { this.closeAllConnections(); this.close(); }); }));
  // The system refuses this address at once, without sending anything.
  const nowhere = { address: "255.255.255.255", family: 4 };
  let addresses = [nowhere];
  t.mock.method(dns, "lookup", async () => addresses);
  await assert.rejects(fetchWeb("http://ohne-weg.example/"), { status: 502, message: "Die Seite ist nicht erreichbar." });
  addresses = [nowhere, { address: "127.0.0.1", family: 4 }];
  assert.equal((await fetchWeb(base.replace("127.0.0.1", "zwei-wege.example"))).status, 200);
});

// ── Answers ─────────────────────────────────────────────────

test("huge and packed answers stay within the limit", async (t) => {
  const answers = { bombe: ["gzip", zlib.gzipSync(Buffer.alloc(64 * 1024 * 1024))], br: ["br", zlib.brotliCompressSync(Buffer.alloc(8 * 1024 * 1024))], kaputt: ["gzip", "not packed at all"] };
  await site(t, (req, res) => {
    const [packing, body] = answers[req.url.slice(1)] ?? [];
    if (!packing) return res.writeHead(200, { "Content-Length": "1000000000000" }).flushHeaders();
    res.writeHead(200, { "Content-Encoding": packing }).end(body);
  });
  assert.equal((await fetchWeb("http://offen.example/bombe", { head: true })).body.length, 1024 * 1024);
  for (const name of ["bombe", "br", "angesagt"]) await assert.rejects(fetchWeb(`http://offen.example/${name}`), { status: 413 }, name);
  await assert.rejects(fetchWeb("http://offen.example/kaputt"), { status: 502, message: "Die Antwort der Seite ist beschädigt." });
});

test("a server that is slow, silent or hangs up ends in time and frees its place", async (t) => {
  const pack = { gzip: zlib.gzipSync, br: zlib.brotliCompressSync, deflate: zlib.deflateSync };
  await site(t, net.createServer((socket) => socket.on("error", () => {}).once("data", (data) => {
    const [, what, packing] = String(data).split(" ")[1].split("/"), start = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n";
    if (what === "wechsel") socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n");
    else if (what === "stumm") socket.end();
    else if (what === "tropft") { socket.write(`${start}\r\n`); const drip = setInterval(() => socket.write("a"), 30); socket.once("close", () => clearInterval(drip)); }
    else if (what === "gesund") socket.end(`${start}Content-Length: 2\r\n\r\nok`);
    else if (what !== "schweigt") {
      socket.write(`${start}${packing ? `Content-Encoding: ${packing}\r\n` : ""}Content-Length: 5000\r\n\r\n`);
      socket.write((pack[packing] ?? Buffer.from)("Halbe Sache ".repeat(20)).subarray(0, 12));
      if (what === "bricht") socket.end();
    }
  })));
  const ways = ["wechsel", "stumm", "tropft", "schweigt", ...["", "/gzip", "/br", "/deflate"].flatMap((packing) => [`bricht${packing}`, `stockt${packing}`])];
  await Promise.all(ways.flatMap((way) => [false, true].map((head) => assert.rejects(fetchWeb(`http://offen.example/${way}`, { seconds: 0.4, head }), { status: /tropft|schweigt|stockt/.test(way) ? 504 : 502 }, `${way} ${head}`))));
  assert.equal((await fetchWeb("http://offen.example/gesund")).body.toString(), "ok");
});

test("a name that never resolves does not outlast the limit", async (t) => {
  t.mock.method(dns, "lookup", () => new Promise(() => {}));
  const awake = setTimeout(() => {}, 3000);
  t.after(() => clearTimeout(awake));
  await assert.rejects(fetchWeb("http://langsam.example/", { seconds: 0.2 }), { status: 504 });
});

// ── What a page says ────────────────────────────────────────

test("the head of a page is read as browsers read it", () => {
  const { title, lang, one, all, linked } = headOf(`<!doctype html><html lang='de-DE'><!-- <meta name=a content=alt> --><script>document.write('<meta name="a" content="Skript">')</script>
    <META NAME=a CONTENT=neu><meta property="og:title" content=""><meta content='"A" > B' name="b"><meta name="b" content="zwei"><title>Gr&ouml;&szlig;e &amp;
    Ma&#223;</title><link rel="icon CANONICAL" href=/hier><link rel="canonical"></head><meta name="spaet" content="x">`);
  assert.deepEqual([title, lang, one(9, "og:title", "a"), all("fehlt", "b"), linked("canonical"), all("spaet")], ["Größe & Maß", "de-DE", "neu", ['"A" > B', "zwei"], ["/hier"], []]);
  // About a tag, or formatted with some.
  assert.deepEqual(["&lt;div&gt;: Das Element", "Genom von &lt;i&gt;E. coli&lt;/i&gt;", "a < b und c > d", "&constructor; &nbsp; &Eacute;", " \n "].map((value) => plain(value)), ["<div>: Das Element", "Genom von E. coli", "a < b und c > d", "&constructor; É", null]);
  const long = plain("Wort ".repeat(500), 300);
  assert.ok(long.length <= 300 && long.endsWith("Wort …"));
});

test("a page made to be slow to read is read quickly", () => {
  const fill = (piece) => piece.repeat(Math.ceil(1024 * 1024 / piece.length)), started = performance.now();
  for (const page of [fill("<meta "), fill("<a \"<b '"), fill("<!-- "), `<title>${fill("<")}</title>`, `<meta ${fill("a")}>`, `<meta a${fill(" ")}=${fill(" ")}>`, fill("<meta name=a content=b>"), fill("<title></title>"), `<meta name=description content="${fill("&a")}">`]) { const head = headOf(page); head.one(1000, "description", "a"); }
  assert.ok(performance.now() - started < 3000, `${Math.round(performance.now() - started)} ms`);
});

// ── Over HTTP ───────────────────────────────────────────────

const pages = new Map(), asked = [];
let app, web, base, project;
const page = (head, type = "text/html; charset=utf-8") => [200, { "Content-Type": type }, `<html lang="de"><head>${head}</head><body>x</body></html>`];
before(async () => {
  web = http.createServer(async ({ url, headers: { accept } }, res) => {
    asked.push([url, accept]);
    const answer = pages.get(url) ?? [404, {}, "nichts"], [status, headers, body] = typeof answer === "function" ? await answer() : answer;
    res.writeHead(status, headers).end(body);
  });
  base = await listen(web);
  Object.assign(process.env, { ASTWERK_LINK_PREVIEW_PRIVATE: "1", ASTWERK_DOI_RESOLVER: `${base}/doi/` });
  app = await startInstance(path.resolve(import.meta.dirname, ".."));
  for (const name of ["ASTWERK_LINK_PREVIEW_PRIVATE", "ASTWERK_DOI_RESOLVER"]) delete process.env[name];
  project = (await app.call("POST", "/api/projects", { name: "Quellen" })).body.id;
});
after(async () => { await app.stop(); web.closeAllConnections(); web.close(); });
const source = async (address, fields) => `/api/items/${(await app.call("POST", `/api/projects/${project}/items`, { title: "Quelle", kind: "source", url: address?.startsWith("/") ? base + address : address, ...fields })).body.id}`;
const ok = async (method, url, body) => { const { status, body: answer } = await app.call(method, url, body); assert.equal(status, 200, JSON.stringify(answer)); return answer; };
const refused = async (status, method, url, message) => { const answer = await app.call(method, url, method === "POST" ? {} : undefined); assert.deepEqual([answer.status, message.test(answer.body.error)], [status, true], JSON.stringify(answer.body)); };

test("a preview has title, description, domain and a picture of ours, and is kept", async () => {
  pages.set("/artikel", page('<title>Ersatz</title><meta property="og:title" content="Wissen &amp; Werkzeuge"><meta property="og:description" content="Mit&nbsp;Umlauten: äöü"><meta property="og:site_name" content="Verlag"><meta property="og:image" content="/bild.png"><link rel="canonical" href="/fest">'));
  pages.set("/bild.png", [200, { "Content-Type": "image/png" }, png(900, 450)]);
  pages.set("/weiter", [302, { Location: "/artikel" }, ""]);
  const at = await source("/weiter"), preview = await ok("GET", `${at}/link`), { title, description, siteName, domain, finalUrl, canonical, lang, image } = preview;
  assert.deepEqual([title, description, siteName, domain, finalUrl, canonical, lang, image], ["Wissen & Werkzeuge", "Mit Umlauten: äöü", "Verlag", "127.0.0.1", `${base}/artikel`, `${base}/fest`, "de", `${at}/link/image`]);
  assert.equal(preview.imageUrl, undefined, "the browser learns no foreign address to load");
  const picture = async (headers) => fetch(`${app.base}${image}?width=300`, { headers }), first = await picture();
  assert.deepEqual([first.headers.get("content-type"), first.headers.get("content-security-policy"), sizeOf(Buffer.from(await first.arrayBuffer())).width], ["image/webp", "sandbox", 320]);
  assert.equal((await picture({ "If-None-Match": first.headers.get("etag") })).status, 304);
  pages.set("/artikel", page("<title>Geändert</title>"));
  const before = asked.length;
  assert.deepEqual([await ok("GET", `${at}/link`), await ok("GET", `${at}/link?refresh=1`)], [preview, preview], "asked again only after a minute");
  assert.equal(asked.length, before);
  // A minute later there is another picture, which a browser must not take for the old one.
  const folder = path.join(app.dir, "previews", "links"), file = path.join(folder, fs.readdirSync(folder)[0]);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), fetchedAt: new Date(Date.now() - 61_000).toISOString() }));
  pages.set("/artikel", page('<title>Neu</title><meta property="og:image" content="/neu.png">'));
  pages.set("/neu.png", [200, { "Content-Type": "image/png" }, png(400, 400)]);
  assert.equal((await ok("GET", `${at}/link?refresh=1`)).title, "Neu");
  assert.equal((await picture({ "If-None-Match": first.headers.get("etag") })).status, 200);
});

test("pages in other character sets, packed pages, files and pages that fail each leave a preview", async () => {
  pages.set("/latin", [200, { "Content-Type": "text/html" }, Buffer.from('<head><meta charset="windows-1252"><title>Gr\xfc\xdfe \x84a\x93</title></head>', "latin1")]);
  pages.set("/gepackt", [200, { "Content-Type": "text/html", "Content-Encoding": "br" }, zlib.brotliCompressSync("<head><title>Gepackt</title></head>")]);
  pages.set("/karg", page('<title>Echt</title><meta property="og:title" content="">'));
  pages.set("/bericht%20neu.pdf", [200, { "Content-Type": "application/pdf" }, "%PDF"]);
  pages.set("/laden", [200, { "Content-Type": "application/zip", "Content-Disposition": "attachment; filename*=UTF-8''gr%C3%B6%C3%9Fe.zip" }, "PK"]);
  pages.set("/kreis", [302, { Location: "/kreis" }, ""]);
  pages.set("/datei", [302, { Location: "file:///etc/passwd" }, ""]);
  const shown = async (address) => { const { title, error } = await ok("GET", `${await source(address)}/link`); return title ?? error; };
  assert.deepEqual(await Promise.all(["/latin", "/gepackt", "/karg", "/bericht%20neu.pdf", "/laden", "/fehlt", "/kreis", "/datei"].map(shown)), ["Grüße „a“", "Gepackt", "Echt", "bericht neu.pdf", "größe.zip",
    "Die Seite antwortet mit HTTP 404.", "Die Seite leitet zu oft weiter.", "Die Seite leitet auf eine nicht abrufbare Adresse weiter. Nur http- und https-Adressen haben eine Linkvorschau."]);
  await refused(404, "GET", `${await source(null)}/link`, /keine Adresse/);
});

test("only real pictures become the picture of a source", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', kinds = { svg: [415, "image/svg+xml", svg], verkleidet: [415, "image/png", svg], html: [415, "image/jpeg", "<html>"], riesig: [413, "image/png", png(60_000, 60_000, undefined, Buffer.alloc(9))], weg: [502] };
  for (const [kind, [status, type, body]] of Object.entries(kinds)) {
    if (type) pages.set(`/${kind}`, [200, { "Content-Type": type }, body]);
    pages.set(`/zu-${kind}`, page(`<title>x</title><meta property="og:image" content="/${kind}">`));
    await refused(status, "GET", `${await source(`/zu-${kind}`)}/link/image`, /./);
  }
  pages.set("/skript", page('<title>x</title><meta property="og:image" content="javascript:alert(1)"><meta name="twitter:image" content="/bild.png">'));
  assert.ok((await ok("GET", `${await source("/skript")}/link`)).image);
  pages.set("/ohne", page("<title>x</title>"));
  await refused(404, "GET", `${await source("/ohne")}/link/image`, /kein Vorschaubild/);
});

test("without the switch of the tests the same app refuses addresses on this computer", async () => {
  const strict = await startInstance(path.resolve(import.meta.dirname, ".."));
  try {
    const { body: { id: owner } } = await strict.call("POST", "/api/projects", { name: "x" }), before = asked.length;
    const link = async (url) => { const { body: { id } } = await strict.call("POST", `/api/projects/${owner}/items`, { title: "x", kind: "source", url }); return (await strict.call("GET", `/api/items/${id}/link`)).body; };
    assert.match((await link(`${base}/artikel`)).error, /Standardports/);
    const { domain, blocked, error } = await link("http://127.0.0.1/");
    assert.deepEqual([domain, blocked, /lokales oder internes Netz/.test(error), asked.length], ["127.0.0.1", true, true, before]);
  } finally { await strict.stop(); }
});

// ── Literature data ─────────────────────────────────────────

test("literature data comes from the page's own tags and the registry, and fills only what is missing", async () => {
  pages.set("/aufsatz", page(`<title>Ein Titel</title><meta name="citation_author" content="Gr&uuml;n, Eva"><meta name="citation_author" content="Blau, Max"><meta name="citation_journal_title" content="Blatt der Seite"><meta name="citation_publication_date" content="2020/05/02">
    <meta name="citation_firstpage" content="7"><meta name="citation_lastpage" content="9"><meta name="citation_doi" content="10.5555/probe">`));
  pages.set("/doi/10.5555/probe", [200, {}, JSON.stringify({ type: "article-journal", title: ["Von &lt;i&gt;E. coli&lt;/i&gt;"], publisher: "Verlag", "container-title": ["Blatt", "Bl."], abstract: "<jats:title>Abstract</jats:title><jats:p>Kurz.</jats:p>", ISSN: ["1111-2222"], score: 12, issued: null })]);
  const at = await source("/aufsatz", { title: "Mein Titel", bibliography: { volume: "3", page: "1" } }), { added, item, suggestedTitle } = await ok("POST", `${at}/metadata`, {}), { accessed, ...found } = item.bibliography;
  assert.deepEqual(found, { volume: "3", page: "1", author: [{ family: "Grün", given: "Eva" }, { family: "Blau", given: "Max" }], issued: { "date-parts": [[2020, 5, 2]] }, "container-title": "Blatt", DOI: "10.5555/probe", type: "article-journal", publisher: "Verlag", ISSN: "1111-2222", abstract: "Kurz." });
  assert.deepEqual([item.title, suggestedTitle, accessed["date-parts"][0].length, added.includes("page")], ["Mein Titel", "Von E. coli", 3, false]);
  assert.match(asked.find(([url]) => url === "/doi/10.5555/probe")[1], /citationstyles/);
  assert.deepEqual((await ok("POST", `${at}/metadata`, {})).added, []);
  // Without an answer of the registry the page still counts, and nothing is guessed from its text.
  pages.set("/ohne-register", page('<meta name="citation_title" content="T"><meta name="citation_doi" content="10.5555/weg">'));
  assert.deepEqual((await ok("POST", `${await source("/ohne-register")}/metadata`, {})).added, ["DOI"]);
  pages.set("/leer", page("<title>Nur Titel</title>Autor: Jemand, 2001"));
  assert.deepEqual((await ok("POST", `${await source("/leer")}/metadata`, {})).item.bibliography, undefined);
  assert.deepEqual(pageMetadata(headOf('<meta name="author" content="https://example.org/profil">')), {});
});

test("literature data that cannot be had says why, and an entry changed meanwhile stays as it is", async () => {
  pages.set("/doi/10.5555/defekt", [500, {}, ""]);
  pages.set("/doi/10.5555/a%23b", [200, {}, '{"publisher":"Mit Raute"}']);
  await refused(404, "POST", `${await source("https://doi.org/10.5555/weg")}/metadata`, /nicht registriert/);
  await refused(502, "POST", `${await source("https://doi.org/10.5555/defekt")}/metadata`, /HTTP 500/);
  await refused(502, "POST", `${await source("/fehlt")}/metadata`, /HTTP 404/);
  await refused(400, "POST", `${await source(null)}/metadata`, /Ohne DOI oder Adresse/);
  assert.equal((await ok("POST", `${await source(null, { bibliography: { DOI: "10.5555/a#b" } })}/metadata`, {})).item.bibliography.publisher, "Mit Raute");
  const at = await source("/langsam"), arrived = Promise.withResolvers(), changed = Promise.withResolvers();
  pages.set("/langsam", async () => { arrived.resolve(); await changed.promise; return page('<meta name="author" content="Eva">'); });
  const answer = refused(409, "POST", `${at}/metadata`, /während des Abrufs geändert/);
  await arrived.promise;
  await ok("PATCH", at, { url: `${base}/anders`, previous: { url: `${base}/langsam` } });
  changed.resolve();
  await answer;
});
