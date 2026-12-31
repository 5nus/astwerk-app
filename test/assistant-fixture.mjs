// Shared test workspace with local stand-ins for the configured AI programs.
import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { startInstance } from "../tools/instance.mjs";
import { aiPrograms } from "./ai-program.mjs";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const only = { skip: process.platform === "win32" && "the stand-in programs need a POSIX system" };
export async function until(check, what) { for (const end = Date.now() + 10_000; Date.now() < end; await wait(20)) { const found = await check(); if (found) return found; } assert.fail(`Never happened: ${what}`); }

/** Codex puts the instructions before the conversation, Claude puts them in its arguments. */
export const messages = ({ input }) => JSON.parse(input.slice(input.indexOf('[{"role"')));

/** Astwerk with both stand-in programs. `allow` tests the connection and switches the assistant on for projects. */
export async function assistant(t, { names, data } = {}) {
  const app = await startInstance(ROOT, { data }), programs = data ? null : aiPrograms(path.join(app.dir, "app-konfiguration"), names);
  t.after(() => app.stop());
  const ok = async (method, url, body) => { const { status, body: answer } = await app.call(method, `/api${url}`, body); assert.equal(status, 200, `${method} ${url}: ${JSON.stringify(answer)}`); return answer; };
  const refused = async (status, method, url, body) => { const answer = await app.call(method, `/api${url}`, body); assert.equal(answer.status, status, `${method} ${url}: ${JSON.stringify(answer.body)}`); return answer.body.error; };
  const choice = (more) => ({ provider: "codex", mode: "chatbot", model: "model-large", read: true, ...more });
  return { app, programs, ok, refused, choice, dir: app.dir,
    async allow(projects, more) { await ok("POST", "/assistant/test", choice(more)); return ok("PUT", "/assistant", { enabled: true, ...choice(more), projects }); },
    /** A project with entries: { id, entries }. */
    async project(name, ...entries) { const { id } = await ok("POST", "/projects", { name }), made = []; for (const entry of entries) made.push((await ok("POST", `/projects/${id}/items`, { kind: "note", parent: null, ...entry })).id); return { id, entries: made }; },
    /** Changes the project itself, or puts it away. */
    async change(id, body, method = "PATCH", what = "") { return ok(method, `/projects/${id}${what}`, { ...body, expected_revision: (await ok("GET", `/projects/${id}`)).project.rev }); },
    async edit(id, entry, fields) { return ok("PATCH", `/items/${entry}`, { ...fields, expected_revision: (await ok("GET", `/projects/${id}`)).items.find((item) => item.id === entry).item_revision }); },
    look: (id) => ok("POST", `/assistant/${id}/analyze`, {}), map: (id) => ok("GET", `/assistant/${id}`),
    /** What the model was asked about projects so far, as the data it got. */
    asked: (kind = "question") => programs.calls(kind).map(call => JSON.parse(messages(call)[0].content)),
    store: (fn) => { const db = new DatabaseSync(path.join(app.dir, "astwerk.db")); try { return fn(db); } finally { db.close(); } } };
}
