// Optional outbound link. Only this process holds the device credential.
// A remote request goes straight to the MCP SDK with this link's rights.
// It never goes to the local HTTP server or to any URL from the caller.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { WEB, grantOf, prepareGrant, readConnectionFile, recordSkills, removeDevice, revoke, trace, writeConnectionFile } from "./connections.mjs";
import { UserError } from "./errors.mjs";
import { mcpFactory } from "./mcp.mjs";
import { discardBody, responseText } from "./response-body.mjs";
import { RELAY } from "./version.mjs";

const token = (text) => typeof text === "string" && /^[\w-]{43}$/.test(text);
const configured = () => {
  const origin = process.env.ASTWERK_RELAY_URL ?? RELAY;
  if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin) return null;
  return origin.startsWith("https://") || (process.env.ASTWERK_ENV === "test" && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) ? origin : null;
};
async function post(origin, route, body, secret, signal, ms = 8000) {
  const timeout = AbortSignal.timeout(ms), stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetch(origin + "/device/" + route, {
    method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
    signal: stop,
    headers: { "content-type": "application/json", ...(secret && { authorization: "Bearer " + secret }) }, body: JSON.stringify(body),
  });
  const { ok, status, headers } = response;
  if (ok && (route === "start" || route === "poll")) {
    // The relay accepts 4 MiB requests. Leave room for its envelope.
    const limit = route === "start" ? 64 * 1024 : 5 * 1024 * 1024;
    return { ok, status, headers, data: JSON.parse(await responseText(response, stop, limit)) };
  }
  discardBody(response.body);
  return { ok, status, headers };
}

// The relay gives a job 30 seconds. Retry a lost reply once under the
// original request ID, without running the underlying operation again.
async function sendReply(origin, answer, secret, signal, deadline, authorized) {
  const budget = 8000 + Math.ceil(Buffer.byteLength(answer.text) / 400);
  for (let attempt = 0; ; attempt++) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0 || signal.aborted || !authorized()) throw new Error("Reply expired");
    try {
      const response = await post(origin, "reply", answer, secret, signal, Math.min(remaining, budget));
      if (attempt || ![502, 503, 504].includes(response.status)) return response;
    } catch (error) {
      if (attempt || signal.aborted) throw error;
    }
  }
}

function handler(db, link, restoring) {
  const current = grantOf(db, WEB);
  const grant = () => {
    if (link.signal.aborted || !link.current() || restoring()) throw new UserError("Verbindung unterbrochen.", 403);
    const choice = current();
    return { ...choice, connection: WEB + "-" + link.identity, writes: choice.writes && link.write, creates: choice.creates && link.write };
  };
  // Associate confirmations with this request only, even if an SDK handler
  // outlives a cancelled request. They never enter the relay envelope.
  const deliveries = new AsyncLocalStorage();
  const make = mcpFactory(db, { grant, afterDelivery: confirm => deliveries.getStore()?.push(confirm), signs: "ChatGPT", localFiles: false, roots: [], purge: false, trash: false,
    onSkills: (sent, revision) => recordSkills(db, WEB, revision, sent),
    onUse: () => { if (!link.signal.aborted) trace(db, WEB, "call"); } });
  const handle = createMcpHandler(make, { maxSubscriptions: 0 });
  link.signal.addEventListener("abort", handle.close, { once: true });
  return async ({ id, body, headers, write }, receipts) => {
    if (!token(id) || !body || body.method === "subscriptions/listen") throw new Error("Ungültige Anfrage");
    link.write = write === true && link.scope;
    grant();
    const protocol = Object.fromEntries(Object.entries(headers ?? {}).filter(([key]) => /^mcp-(protocol-version|name|method|param-[\w-]+)$/.test(key)));
    const answer = await deliveries.run(receipts, () => handle.fetch(new Request("https://astwerk.invalid/mcp", {
      method: "POST", signal: link.signal, headers: { ...protocol, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body),
    })));
    const text = await answer.text();
    if (Buffer.byteLength(text) > 37 * 1024 * 1024) return { id, status: 413, text: '{"error":"too_large"}' };
    return { id, text, status: answer.status, stream: answer.headers.get("content-type")?.startsWith("text/event-stream") };
  };
}

export function browserChat(db, closing, restoring) {
  const origin = configured(), file = path.join(db.dir, "verbindungen", WEB + ".device");
  // Local only. A copy of the credentials must not join the original poller.
  function binding() {
    const dir = fs.realpathSync.native(db.dir), stat = fs.statSync(dir, { bigint: true });
    return createHash("sha256").update(JSON.stringify([dir, String(stat.ino), String(stat.birthtimeNs)])).digest("hex");
  }
  let link, starting = false, status = "idle";
  // A poll can outlive its local device. Never apply a replacement's
  // permissions to an earlier connection or remove its credentials.
  function current(own) {
    if (own !== link || own.signal.aborted) return false;
    if (own.pending) return true;
    try {
      const saved = readConnectionFile(db, WEB + ".device");
      return saved.identity === own.identity && saved.secret === own.secret && saved.origin === origin && saved.binding === binding();
    } catch { return false; }
  }
  function inactive(own) {
    own.controller.abort();
    if (link === own) { link = null; status = "inactive"; }
  }
  function forget(next) {
    if (link && !current(link)) return inactive(link);
    const pending = link?.pending, identity = link?.identity;
    link?.controller.abort();
    link = null;
    status = next;
    // Pending consent owns no persisted grant or device. A later one may exist.
    if (pending) return;
    revoke(db, WEB);
    removeDevice(db, identity);
  }
  async function disconnect(next = "idle") {
    const secret = link?.secret;
    forget(next);
    if (secret) await post(origin, "revoke", {}, secret, closing, 2500).catch(() => {});
  }
  function attach(secret, identity, pending) {
    const controller = new AbortController(), signal = AbortSignal.any([closing, controller.signal]);
    link = { controller, signal, secret, identity, pending, current() { return current(this); } };
    status = pending ? "waiting" : "connecting";
    if (pending) {
      const timer = setTimeout(() => { if (link?.pending === pending) disconnect("expired"); }, Math.max(0, pending.expires - Date.now()));
      link.clearTimer = () => clearTimeout(timer);
      signal.addEventListener("abort", link.clearTimer, { once: true });
    }
    run(link).catch(() => { if (!signal.aborted) forget("revoked"); });
  }
  async function run(own) {
    const { signal, secret, identity } = own, execute = handler(db, own, restoring);
    let active, retry = 500;
    while (!signal.aborted) {
      try {
        if (!current(own)) return inactive(own);
        const response = await post(origin, "poll", { active }, secret, signal, 30_000);
        if (signal.aborted) break;
        if (!current(own)) return inactive(own);
        if (response.status === 401) return forget(own.pending ? "expired" : "revoked");
        if (response.status === 409) {
          // A second poller has taken over. Never revoke its credential remotely.
          return inactive(own);
        }
        if (!response.ok) throw new Error();
        const event = response.data;
        if (signal.aborted) break;
        if (event.retry) continue;
        active = event.active === true;
        own.scope = event.write === true;
        if (active && own.pending) {
          try {
            writeConnectionFile(db, WEB + ".device", JSON.stringify({ origin, secret, identity, binding: binding() }));
            try { own.pending.grant(); }
            catch (error) {
              removeDevice(db, identity);
              throw error;
            }
            trace(db, WEB, "start");
          } catch { return disconnect("revoked"); }
          own.clearTimer();
          own.pending = null;
        }
        status = active ? "connected" : "waiting";
        if (active && event.request) {
          const deadline = performance.now() + 29_000, grant = grantOf(db, WEB);
          const permissions = () => JSON.stringify([grant(), db.generation()]);
          const before = permissions(), receipts = [];
          let answer;
          try { answer = await execute(event.request, receipts); }
          catch { answer = { id: event.request.id, status: 500, text: '{"error":"request_failed"}' }; }
          if (signal.aborted) break;
          // A successful write may itself have created or archived a project.
          const projects = () => JSON.stringify(db.all("SELECT remote_key, ai_access, archived_at, trashed_at FROM projects ORDER BY id"));
          const after = projects();
          const sent = await sendReply(origin, answer, secret, signal, deadline,
            () => current(own) && !restoring() && before === permissions() && after === projects());
          if (sent.ok && answer.status === 200) for (const confirm of receipts) confirm();
          if (sent.status === 401 && !signal.aborted) return forget("revoked");
          if (!sent.ok && sent.status !== 404) throw new Error();
        }
        retry = 500;
      } catch {
        if (signal.aborted) break;
        if (!current(own)) return inactive(own);
        status = "offline";
        active = undefined;
        await sleep(retry, null, { signal }).catch(() => {});
        retry = Math.min(20_000, retry * 2);
      }
    }
  }
  async function pair({ access }) {
    if (!origin) throw new UserError("ChatGPT im Browser ist für diese Ausgabe noch nicht eingerichtet.", 503);
    if (link || starting || status === "inactive") throw new UserError("Zuerst die bestehende Verbindung trennen.", 409);
    if (!access || !Object.hasOwn(access, "projects")) throw new UserError("Projekte ausdrücklich auswählen.");
    starting = true;
    try {
      const grant = prepareGrant(db, WEB, access);
      let result;
      try {
        const response = await post(origin, "start", {}, null, closing);
        if (!response.ok) throw new Error();
        result = response.data;
        const now = Date.now(), server = Date.parse(response.headers.get("date"));
        const left = result.expires - (Number.isFinite(server) ? server : now);
        if (closing.aborted || !token(result.secret) || !/^[A-Z2-9]{4}(-[A-Z2-9]{4}){2}$/.test(result.code) ||
          !Number.isSafeInteger(result.expires) || left <= 0 || left > 360_000) throw new Error();
        result.expires = now + Math.min(left, 300_000);
      } catch {
        throw new UserError("Verbindung zu Astwerk fehlgeschlagen. Prüfe das Netz und versuche es erneut.", 503);
      }
      const pending = { code: result.code, expires: result.expires, revision: randomUUID() };
      attach(result.secret, randomUUID(), { ...pending, grant });
      return pending;
    } finally { starting = false; }
  }
  if (origin && (fs.existsSync(file) || fs.existsSync(path.join(db.dir, "verbindungen", WEB + ".json")))) {
    try {
      const saved = readConnectionFile(db, WEB + ".device");
      grantOf(db, WEB)();
      if (saved.binding !== binding() || saved.origin !== origin || !token(saved.secret) || !saved.identity) throw new Error();
      attach(saved.secret, saved.identity);
    } catch { status = "inactive"; }
  }
  return {
    pair, async disconnect() {
      if (starting) throw new UserError("Verbindung wird noch aufgebaut.", 409);
      await disconnect();
    },
    state: () => ({ publicUrl: origin && origin + "/mcp", browser: { status, pending: !!link?.pending, pendingRevision: link?.pending?.revision, write: link?.scope } }),
  };
}
