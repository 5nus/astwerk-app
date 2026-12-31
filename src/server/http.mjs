// The server of the local app: the interface, its API and its files on
// 127.0.0.1. It answers no foreign Host or Origin, so neither other machines
// nor websites open in the browser reach it.
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { readBlob, sweepFiles } from "./blobs.mjs";
import { archiveRoutes } from "./archives-api.mjs";
import { assistantRoutes } from "./assistant-api.mjs";
import { backupRoutes } from "./backups-api.mjs";
import { boardRoutes, createAttachment, createTemporary } from "./board-api.mjs";
import { documentRoutes } from "./documents-api.mjs";
import { UserError, describeError, missing } from "./errors.mjs";
import { INLINE_MIME } from "./file-types.mjs";
import { licenseRoutes } from "./licenses.mjs";
import { JSON_LIMIT, MiB } from "./limits.mjs";
import { mcpFactory, mcpOverHttp } from "./mcp.mjs";
import { Answer, routeTable } from "./routes.mjs";
import { keepSwept, sweepTemporary } from "./temporary.mjs";
import { identifier, isObject } from "./values.mjs";
import { VERSION } from "./version.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FILE_LIMIT = 200 * MiB, MCP_LIMIT = 4 * MiB;
const JSON_TYPE = "application/json; charset=utf-8";
export const SECURITY = {
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
};

function send(res, status, body, type = JSON_TYPE, headers = {}) {
  res.writeHead(status, { ...SECURITY, "Content-Type": type, "Cache-Control": "no-store", ...headers });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function sendError(res, error) {
  const { status, body } = describeError(error);
  if (status === 500) console.error(error);
  if (res.headersSent) return res.destroy();
  send(res, status, body, JSON_TYPE, status === 429 ? { "Retry-After": "2" } : {});
}

async function readBody(req, limit, message = "Anfrage ist zu groß") {
  // An announced size is refused before reading, so the browser gets the reason and not a cut connection.
  if (Number(req.headers["content-length"]) > limit) throw new UserError(message, 413);
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new UserError(message, 413);
      chunks.push(chunk);
    }
  } catch (error) { throw error instanceof UserError ? error : new UserError("Die Übertragung wurde abgebrochen."); }
  return Buffer.concat(chunks);
}
// Project trees use a flat array of parent references. Limit JSON nesting
// separately, before validation, receipt sorting or logging can recurse.
function checkNesting(value, depth = 0) {
  if (value === null || typeof value !== "object") return;
  if (depth >= 256) throw new UserError("Die Eingabe ist zu tief verschachtelt.");
  if (Array.isArray(value)) {
    for (const child of value) checkNesting(child, depth + 1);
  } else for (const key of Object.keys(value)) checkNesting(value[key], depth + 1);
}
async function readJson(req, limit = JSON_LIMIT) {
  const bytes = await readBody(req, limit);
  if (!bytes.length) return {};
  let value;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new UserError("Ungültiges JSON"); }
  if (!isObject(value)) throw new UserError("Objekt als Eingabe erwartet");
  checkNesting(value);
  return value;
}

// ── The interface ───────────────────────────────────────────

export const TYPES = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", png: "image/png", webp: "image/webp",
  webmanifest: "application/manifest+json", woff2: "font/woff2" };
/** Folders whose files are public code. Nothing else is served from disk. */
const PUBLIC = [["/shared/", "src/shared/"], ["/", "src/web/"]];
const assets = new Map();
function assetFor(pathname) {
  if (pathname === "/") pathname = "/index.html";
  if (!/^(\/[a-z][\w-]*)+\.[a-z0-9]+$/.test(pathname)) return null;
  const type = TYPES[pathname.split(".").at(-1)], [prefix, folder] = PUBLIC.find(([start]) => pathname.startsWith(start)), file = path.join(ROOT, folder, pathname.slice(prefix.length));
  const stat = type && fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  const known = assets.get(file), stamp = `${stat.mtimeMs}:${stat.size}`;
  if (known?.stamp === stamp) return known;
  const bytes = fs.readFileSync(file), asset = { stamp, bytes, type, etag: `W/"${createHash("sha256").update(bytes).digest("hex")}"`, gzip: /\.(m?js|css|svg|html)$/.test(file) ? gzipSync(bytes) : null, kept: file.endsWith(".woff2") };
  assets.set(file, asset);
  return asset;
}
function sendAsset(req, res, { bytes, gzip, etag, type, kept }) {
  // A font never changes under its name; everything else is asked for again.
  const headers = { "Cache-Control": kept ? "public, max-age=31536000, immutable" : "public, no-cache", ETag: etag, Vary: "Accept-Encoding" };
  if (req.headers["if-none-match"] === etag) { res.writeHead(304, { ...SECURITY, ...headers }); return res.end(); }
  const packed = gzip && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers["accept-encoding"] ?? "");
  send(res, 200, packed ? gzip : bytes, type, { ...headers, ...(packed && { "Content-Encoding": "gzip" }) });
}

// ── Requests ────────────────────────────────────────────────

const languageOf = (req) => (req.headers["x-astwerk-language"] === "de" ? "de" : "en");
/** Sends what a handler returned. A stream that breaks breaks the download instead of completing it. */
async function sendAnswer(req, res, answer) {
  if (!(answer instanceof Answer)) return send(res, 200, answer ?? {}, typeof answer === "string" ? "text/markdown; charset=utf-8" : JSON_TYPE);
  const { body, type, headers, etag } = answer, all = { ...headers, ...(etag && { "Cache-Control": "private, no-cache", ETag: etag }) };
  if (etag && req.headers["if-none-match"] === etag) { res.writeHead(304, { ...SECURITY, ...all }); return res.end(); }
  if (typeof body === "string" || Buffer.isBuffer(body)) return send(res, 200, body, type, all);
  res.writeHead(200, { ...SECURITY, "Content-Type": type, "Cache-Control": "no-store", ...all });
  await pipeline(body, res);
}

/** Answers a request of the board whose origin has been checked. */
export function boardHandler(db, { info = () => ({ version: VERSION }), ...own } = {}) {
  const { routes, on } = routeTable();
  for (const register of [boardRoutes, documentRoutes, archiveRoutes, backupRoutes, assistantRoutes, licenseRoutes]) register(on, db, own);
  const tooLarge = `Die Datei ist größer als ${FILE_LIMIT / MiB} MiB.`;

  function sendFile(res, sha, query) {
    if (!db.get(`SELECT 1 FROM items WHERE file = ?1 UNION ALL SELECT 1 FROM temporary_items WHERE file = ?1 AND expires_at > ?2
      UNION ALL SELECT 1 FROM history_objects WHERE json_extract(json, '$.file') = ?1 LIMIT 1`, sha, new Date().toISOString())) throw missing("Datei nicht gefunden.");
    const bytes = readBlob(db, { file: sha }), wanted = query.get("type") ?? "", inline = INLINE_MIME.test(wanted), type = inline ? wanted : "application/octet-stream";
    send(res, 200, bytes, type, {
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${(query.get("name") ?? "datei").replace(/[^\w.\- ]/g, "_")}"`,
      // A sandbox would keep the browser from showing a PDF.
      "Content-Security-Policy": type === "application/pdf" ? "default-src 'none'; frame-ancestors 'self'" : "sandbox", "Cache-Control": "private, no-store",
    });
  }
  async function receive(req, project, temporary, query) {
    if (new Set(query.keys()).size !== query.size) throw new UserError("Mehrdeutige Angaben zum Hochladen.");
    const parent = query.get("parent") || "auto", minutes = query.get("expiresInMinutes");
    if (!/^(auto|root|\d+)$/.test(parent)) throw new UserError("Ungültiger Ablageort.");
    const file = { name: query.get("name") ?? "Datei", mime: req.headers["content-type"], bytes: await readBody(req, FILE_LIMIT, tooLarge) };
    if (!temporary) return createAttachment(db, project, { ...file, parent: parent === "root" ? null : parent === "auto" ? parent : identifier(parent) }, query.get("request_id") ?? undefined);
    return createTemporary(db, project, { workspace: query.get("workspace") ?? undefined, title: query.get("title") ?? undefined, expiresAt: query.get("expiresAt") ?? undefined, expiresInMinutes: minutes === null ? undefined : Number(minutes), file }, query.get("request_id") ?? undefined, { limit: FILE_LIMIT });
  }

  return async (req, res, url) => {
    if (req.method === "GET") return handle(req, res, url);
    return db.withinGeneration(() => {
      const expected = req.headers["x-astwerk-generation"];
      if (expected !== undefined && expected !== String(db.generation()))
        throw new UserError("Bestand wiederhergestellt. Bitte neu laden.", 409, "REVISION_CONFLICT");
      return handle(req, res, url);
    });
  };
  async function handle(req, res, { pathname, searchParams: query }) {
    if (req.method === "GET" && pathname === "/api/info") return send(res, 200, info());
    const file = req.method === "GET" && /^\/files\/([a-f0-9]{64})$/.exec(pathname);
    if (file) return sendFile(res, file[1], query);
    const upload = req.method === "POST" && /^\/api\/projects\/(\d+)\/(temporary\/)?files$/.exec(pathname);
    if (upload) return send(res, 200, await receive(req, identifier(upload[1]), !!upload[2], query));
    for (const { method, pattern, run, raw } of routes) {
      const match = method === req.method && pattern.exec(pathname);
      if (!match) continue;
      const body = raw || method === "GET" || method === "DELETE" ? {} : await readJson(req);
      if (method !== "GET") db.checkGeneration();
      return sendAnswer(req, res, await run({ params: match.slice(1).map((value) => (/^\d+$/.test(value) ? identifier(value) : value)), body, query, lang: languageOf(req), req }));
    }
    throw missing("Nicht gefunden");
  };
}

/**
 * `own`: { connections, updates, support } of the app on this computer (connect.mjs, updates.mjs, support.mjs).
 * `host`: the only name the server answers to, for a server that does not listen on a port.
 */
export function createServer(db, { host, ...own } = {}) {
  let hosts = new Set([host]);
  const handle = boardHandler(db, { ...own, info: () => ({ root: path.resolve(ROOT), data: db.dir, port: server.address()?.port ?? null, node: process.execPath, env: process.env.ASTWERK_ENV || "development", version: VERSION }) });
  // The local board must be able to diagnose a broken skill even if MCP cannot start.
  let mcp;
  const answer = async (req, res, url) => {
    if (own.backups?.restoring() && /^\/(api\/|mcp$)/.test(url.pathname)) throw new UserError("Astwerk stellt den Datenbestand gerade wieder her.", 503);
    if (url.pathname === "/mcp") {
      mcp ??= mcpOverHttp(mcpFactory(db), (res, status, error, headers) => send(res, status, { error }, JSON_TYPE, headers));
      return db.withinGeneration(async () => mcp(req, res, req.method === "POST" ? await readJson(req, MCP_LIMIT) : undefined));
    }
    return handle(req, res, url);
  };
  const server = http.createServer((req, res) => {
    const { host: name = "", origin } = req.headers;
    if (!hosts.has(name)) return send(res, 403, { error: "Unbekannter Host" });
    if (origin && origin !== `http://${name}`) return send(res, 403, { error: "Fremde Herkunft" });
    let url;
    try { url = new URL(req.url, `http://${name}`); }
    catch { return sendError(res, new UserError("Ungültige Adresse.")); }
    const asset = ["GET", "HEAD"].includes(req.method) && assetFor(url.pathname);
    if (asset) return sendAsset(req, res, asset);
    answer(req, res, url).catch((error) => sendError(res, error));
  });
  server.on("listening", () => { const { port } = server.address(); hosts = new Set(["127.0.0.1", "localhost", "[::1]"].map((name) => `${name}:${port}`)); });
  server.once("close", keepSwept(() => sweepTemporary(db)));
  server.once("close", keepSwept(() => sweepFiles(db.sql, db.dir), 86_400_000));
  return server;
}
