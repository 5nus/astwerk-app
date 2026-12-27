// Requests to the server, and the line that says when it cannot be reached.
import { decodeImport } from "../../shared/unicode.mjs";
import { account, publicView, scoped } from "./config.js";
import { language, serverText, t } from "./i18n.js";

export async function jsonFile(file, invalid = t("Invalid JSON file.")) {
  const text = decodeImport(new Uint8Array(await file.arrayBuffer()));
  if (text === null) throw new Error(t("Save the file as UTF-8 without null characters."));
  try { return JSON.parse(text); }
  catch { throw new Error(invalid); }
}

// Project forms retain the workspace the person saw, even when confirmation is delayed.
export let generation;
export const setGeneration = value => { generation = value; };
let line;
function reachable(ok) {
  if (ok) { line?.remove(); line = null; return; }
  if (line) return;
  line = document.createElement("div");
  line.className = "connection-lost";
  line.setAttribute("role", "status");
  line.textContent = `${t("No connection to the server.")} ${t("Astwerk will keep trying.")}`;
  document.body.append(line);
}

const seenGeneration = () => document.querySelector("#dialog[open] form")?.dataset.generation ?? generation;

// Remember only a fingerprint and the receipt metadata. Never put temporary
// texts or files in storage. Receipts belong to this tab, account and restore.
const pending = new Map(), active = new Map();
const receipts = scoped("astwerk:unconfirmed");
function readReceipts() {
  if (pending.size) return;
  try {
    for (const [key, value] of JSON.parse(sessionStorage.getItem(receipts) ?? "[]")) {
      if (typeof key === "string" && typeof value?.request_id === "string" && Number.isSafeInteger(value.stamp)) pending.set(key, value);
    }
  } catch { /* A denied storage area still permits retries in this page. */ }
}
function remember() {
  try {
    if (pending.size) sessionStorage.setItem(receipts, JSON.stringify([...pending]));
    else sessionStorage.removeItem(receipts);
  } catch { /* The in-memory receipt stays available. */ }
}
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
const lifetime = 7 * 86400_000;

/** Reuse an unacknowledged creation across a reload. Matching includes the
 * destination, while a revision for a retry is always the original one. */
export async function creation(scope, input, send, { revision, seen = seenGeneration() } = {}) {
  const purpose = [String(seen), scope].join(":"), key = await digest(new TextEncoder().encode(JSON.stringify([purpose, input])));
  readReceipts();
  if (active.has(key)) return active.get(key);
  let attempt = pending.get(key);
  const old = attempt && Date.now() - attempt.stamp >= lifetime;
  const changed = !attempt && [...pending.values()].some(value => value.scope === purpose && !value.noted);
  if ((old || changed) && !window.confirm(t("The previous save was not confirmed. Check the board first to avoid duplicates. Create a separate entry anyway?")))
    throw new Error(t("Check the previous save before trying again."));
  if (changed) for (const value of pending.values()) if (value.scope === purpose) value.noted = true;
  if (!attempt || old) {
    attempt = { request_id: crypto.randomUUID(), stamp: Date.now(), revision, scope: purpose };
    pending.set(key, attempt);
    remember();
  }
  const done = () => { pending.delete(key); remember(); };
  const task = Promise.resolve().then(() => send(attempt, seen)).then(value => {
    done();
    return value;
  }, error => {
    // A definite refusal made no change. A missing reply or a server
    // failure may have happened after the commit.
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && !retryable(error)) done();
    throw error;
  }).finally(() => active.delete(key));
  active.set(key, task);
  return task;
}

export async function createOnce(method, url, body) {
  if (body.dry || body.request_id) return api(method, url, body);
  const { expected_revision, ...fields } = body;
  return creation(method + " " + url, fields, ({ request_id, revision }, seen) =>
    api(method, url, { ...fields, expected_revision: revision, request_id }, undefined, seen), { revision: expected_revision });
}

export async function uploadOnce(url, query, file, seen = seenGeneration()) {
  // Avoid a second full copy of a large attachment in the browser. The
  // server compares the digest of every byte before accepting the receipt.
  const bytes = file.size > 2 * 1024 * 1024 ? new Blob([file.slice(0, 65536), file.slice(-65536)]) : file;
  const fingerprint = await digest(await bytes.arrayBuffer());
  const name = await digest(new TextEncoder().encode(query.get("name") ?? ""));
  return creation("POST " + url + ":" + name, [query.toString(), file.size, file.type, fingerprint], ({ request_id }) => {
    const params = new URLSearchParams(query);
    params.set("request_id", request_id);
    return api("POST", url + "?" + params, file, undefined, seen);
  }, { seen });
}

/** Answers with the parsed reply. An error carries `status`, unless the server was not reached at all. */
export async function api(method, url, body, signal, seen = seenGeneration()) {
  if (publicView) return (await import("../site/public-data.js")).read(method, url);
  const file = body instanceof Blob;
  const headers = { "X-Astwerk-Api": "1", "X-Astwerk-Language": language(), ...(body !== undefined && !file && { "Content-Type": "application/json" }), ...(account && { "X-Astwerk-Account": account }) };
  if (method !== "GET" && seen !== undefined && url.startsWith("/api/")) headers["X-Astwerk-Generation"] = String(seen);
  let res, data;
  try {
    res = await fetch(url, { method, headers, signal, body: file || body === undefined ? body : JSON.stringify(body) });
    if (res.headers.get("X-Astwerk-Offline") === "1") throw new Error("offline");
    data = (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text();
  } catch {
    signal?.throwIfAborted();
    reachable(false);
    throw new Error(t("No connection to the server."));
  }
  reachable(true);
  if (res.status === 401 && account) location.replace("/");
  if (res.ok) return data;
  const message = data?.error ?? data ?? res.statusText;
  throw Object.assign(new Error(serverText(message)), { status: res.status, raw: message, details: data?.details });
}

/** Whether asking again can help: a busy or unreachable server, not a refusal. */
export const retryable = (error) => !error?.status || [422, 429, 500, 502, 503, 504].includes(error.status);
export const reason = (error) => (error?.status ? error.message : t("No connection to the server."));

/** Runs `refresh` whenever the window is looked at again or the network returns. */
export function onResume(refresh) {
  const look = () => { if (!document.hidden) refresh(); };
  document.addEventListener("visibilitychange", look);
  addEventListener("online", look);
}

export function downloadFile(url, name = "") {
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
}
export function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  downloadFile(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
