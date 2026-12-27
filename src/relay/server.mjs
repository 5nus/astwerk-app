// Public MCP is a separate process, behind HTTPS. There is deliberately no
// general-purpose proxy, file route, workspace database or board API here.
import http from "node:http";
import { once } from "node:events";
import { authorization, check, Failure, single } from "./authorization.mjs";
import { channels } from "./channel.mjs";
import { consent } from "./consent.mjs";

const MiB = 1024 * 1024, FORM = "application/x-www-form-urlencoded";
const METHODS = new Set(["initialize", "notifications/initialized", "notifications/cancelled", "ping", "tools/list", "tools/call",
  "prompts/list", "prompts/get", "resources/list", "resources/read", "resources/templates/list", "skills/list", "skills/get"]);
const bearer = (req) => /^Bearer ([\w-]{43})$/i.exec(req.headers.authorization)?.[1];
const policy = { "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "same-origin",
  "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'; form-action 'self' https://chatgpt.com" };

async function read(req, limit = 16_384, type = "application/json") {
  check(req.headers["content-type"]?.split(";")[0].trim() === type, "unsupported_media_type", 415);
  const bytes = [];
  let size = 0;
  check(!(Number(req.headers["content-length"]) > limit), "too_large", 413);
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    size += part.length;
    check(size <= limit, "too_large", 413);
    bytes.push(part);
  }
  const text = Buffer.concat(bytes).toString("utf8");
  if (type === FORM) return single(new URLSearchParams(text));
  let value;
  try { value = JSON.parse(text); } catch { throw new Failure(400, "invalid_json"); }
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}

function respond(res, { status = 200, body, text, html, headers = {}, stream }) {
  if (res.destroyed) return;
  const type = html ? "text/html; charset=utf-8" : stream ? "text/event-stream" : "application/json";
  res.writeHead(status, { ...policy, "content-type": type, ...headers });
  res.end(html ?? text ?? (status === 204 ? "" : JSON.stringify(body ?? { error: "device_unavailable" })));
}

function router(issuer, auth, peers) {
  const host = new URL(issuer).host, secure = issuer.startsWith("https:");
  const cookie = (id) => (secure ? "__Host-" : "") + "astwerk_" + id;
  const challenge = `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp", scope="astwerk:read astwerk:write"`;
  // A last limit for anonymous work. Apply per-source limits at the HTTPS
  // edge, which knows the actual peer. Never trust a forwarded IP here.
  let start = 0, requests = 0, reserved = 0;
  async function replyBody(device, req) {
    check(device.active && peers.expecting(device.device), "unknown_request", 404);
    const capacity = 40 * MiB, bytes = Math.min(capacity, Number(req.headers["content-length"]) || capacity);
    check(reserved + bytes <= 160 * MiB, "busy", 429);
    reserved += bytes;
    try { return await read(req, capacity); } finally { reserved -= bytes; }
  }
  function anonymous() {
    if (Date.now() - start > 60_000) { start = Date.now(); requests = 0; }
    check(++requests <= 1200, "slow_down", 429);
  }
  return async (req, signal) => {
    check(req.headers.host === host && req.url.startsWith("/") && !req.url.startsWith("//"), "invalid_host", 403);
    const url = new URL(req.url, issuer), path = url.pathname, german = /^de/i.test(req.headers["accept-language"] ?? "");
    check(url.origin === issuer && (!url.search || path === "/authorize"));
    if (req.method === "GET" && path === "/authorize") {
      anonymous();
      const flow = auth.authorize(url.searchParams);
      return { html: consent(flow.id, flow.write, german), headers: { "set-cookie":
        `${cookie(flow.id)}=${flow.cookie}; Path=/; Max-Age=300; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}` } };
    }
    const origin = req.headers.origin;
    check(!origin || origin === issuer || (path === "/mcp" && origin === "https://chatgpt.com"), "invalid_origin", 403);
    if (req.method === "GET") {
      if (["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"].includes(path)) return { body: auth.protectedResource };
      if (path === "/.well-known/oauth-authorization-server") return { body: auth.metadata };
    }
    if (path === "/mcp") {
      const current = () => auth.lookup(bearer(req), false);
      if (!current()?.active) return { status: 401, headers: { "www-authenticate": challenge }, body: { error: "invalid_token" } };
      if (req.method !== "POST") return { status: 405, headers: { allow: "POST" }, body: { error: "method_not_allowed" } };
      const body = await read(req, 4 * MiB), link = current();
      check(link?.active, "invalid_token", 401);
      check(body.jsonrpc === "2.0" && METHODS.has(body.method));
      check(!signal.aborted, "cancelled");
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => ["mcp-protocol-version", "mcp-name", "mcp-method"].includes(name) || name.startsWith("mcp-param-")));
      return peers.call(link, { body, headers }, signal);
    }
    check(req.method === "POST", "not_found", 404);
    if (path.startsWith("/device/") && path !== "/device/start") {
      const device = () => auth.lookup(bearer(req), true);
      const peer = device();
      check(peer, "invalid_device", 401);
      const data = path === "/device/reply" ? await replyBody(peer, req) : await read(req, 1024), link = device();
      check(link, "invalid_device", 401);
      check(!signal.aborted, "cancelled");
      if (path === "/device/revoke") { auth.revoke(link.device); return { status: 204 }; }
      if (path === "/device/poll") return peers.poll(link, data.active, signal);
      if (path === "/device/reply" && link.active) return peers.reply(link, data);
      throw new Failure(404, "not_found");
    }
    if (path === "/token" || path === "/revoke") {
      const params = await read(req, 16_384, FORM);
      if (path === "/token") return { body: auth.token(params) };
      auth.disconnect(params);
      return { text: "" };
    }
    anonymous();
    if (path === "/register") return { status: 201, body: auth.register(await read(req)) };
    if (path === "/device/start") { await read(req); return { status: 201, body: auth.start() }; }
    if (path === "/approve") {
      check(origin === issuer, "invalid_origin", 403);
      const form = await read(req, 4096, FORM), name = cookie(form.id) + "=";
      const decision = auth.approve(form, req.headers.cookie?.split(/;\s*/).find((part) => part.startsWith(name))?.slice(name.length));
      if (typeof decision !== "string") return { status: 400, html: consent(form.id, decision.write, german, true) };
      return { status: 303, text: "", headers: { location: decision, "set-cookie":
        `${name}; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}` } };
    }
    throw new Failure(404, "not_found");
  };
}

export async function listenRelay({ origin, file, port = 0, test = false, now, ...limits }) {
  if (!test && (!origin?.startsWith("https://") || new URL(origin).origin !== origin || !file)) throw new Error("Öffentliche HTTPS-Adresse ohne Pfad und eigene Datenbank angeben.");
  const peers = channels(limits);
  let dispatch;
  const server = http.createServer({ requestTimeout: 35_000, headersTimeout: 10_000 }, async (req, res) => {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try { respond(res, await dispatch(req, controller.signal)); }
    catch (error) {
      const expected = error instanceof Failure;
      respond(res, { status: expected ? error.status : 500, body: { error: expected ? error.message : "server_error" } });
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  let auth;
  try {
    auth = authorization(origin ?? base, file ?? ":memory:", peers.changed, now);
    dispatch = router(origin ?? base, auth, peers);
  } catch (error) { server.close(); throw error; }
  const timer = setInterval(auth.sweep, 10_000);
  return { base, async close() {
    clearInterval(timer);
    const closed = once(server, "close");
    server.close();
    peers.close();
    server.closeAllConnections();
    await closed;
    auth.close();
  } };
}
