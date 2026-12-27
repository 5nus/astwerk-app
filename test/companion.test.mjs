// The real companion and local review-only MCP process. Only fake clients
// under this test's home folder or an in-memory Ollama reply can answer.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { companion, options } from "../src/server/companion.mjs";
import { startInstance } from "../tools/instance.mjs";
import { aiPrograms } from "./ai-program.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), posix = { skip: process.platform === "win32" && "test clients require POSIX" };
const finding = { assessment: "All evidence is incomplete.", suggestions: [] };
const atStart = (provider, trigger = "startup") => ({ action: "configure", trigger, tasks: false, hours: 0, limit: 3, companion: { provider, daily: 2, always: false, journal: false } });

async function fixture(t) {
  const app = await startInstance(ROOT);
  t.after(() => app.stop());
  const home = path.join(app.dir, "app-konfiguration"), programs = process.platform !== "win32" && aiPrograms(home);
  async function ok(method, url, fields) {
    const { status, body } = await app.call(method, "/api/projects" + url, fields);
    assert.equal(status, 200, JSON.stringify(body));
    return body;
  }
  const { id } = await ok("POST", "", { name: "Study" });
  const { id: entry } = await ok("POST", `/${id}/items`, { title: "Rainfall in June", kind: "finding", body: "Research sample" });
  const board = () => ok("GET", "/" + id), decide = async change => ok("POST", `/${id}/review-request`, { ...change, expected_revision: (await board()).project.rev });
  const base = ["--data", app.dir, "--project", String(id)];
  const config = params => options({ project: String(id), data: app.dir, provider: "ollama", model: "local:7b", ...params });
  async function run(...args) {
    const env = { PATH: path.dirname(process.execPath), HOME: home, ASTWERK_ENV: "test", ASTWERK_CONNECT_HOME: home };
    const { stdout, stderr, code = 0 } = await promisify(execFile)(process.execPath, ["bin/companion.mjs", ...args], { cwd: ROOT, env, timeout: 15_000 }).catch(error => error);
    assert.equal(stderr, "");
    assert.doesNotMatch(stdout, /Rainfall|Research sample|assessment|instructions|snapshot/);
    const result = JSON.parse(stdout);
    assert.equal(code, result.message ? result.status === "options" ? 2 : 1 : 0, stdout);
    return result;
  }
  return { programs, run, board, decide, base, config, entry };
}

test("the companion rejects arbitrary clients, shell fragments, competing modes and ambiguous arguments", async t => {
  const { run, base } = await fixture(t);
  const missing = path.join(base[1], "typo");
  assert.equal((await run("--data", missing, "--project", "1", "--provider", "codex")).status, "scope");
  assert.equal(existsSync(missing), false);
  for (const args of [[], ["--provider", "echo"], ["--provider", "ollama"], ["--provider", "codex", "--model", "a;echo"],
    ["--provider", "claude", "--watch", "--session"], ["--provider", "codex", "--provider", "claude"], ["--provider", "ollama", "--model", "qwen:cloud"]]) {
    assert.equal((await run(...base, ...args)).status, "options");
  }
});

test("a model offered last time must still be authorized on this launch", posix, async t => {
  const { run, base, decide, board, programs } = await fixture(t);
  const permit = agent_model => decide({ action: "assistant", prompt: "", skills: [], relay: true, provider: "codex", agent_model });
  await permit("");
  assert.equal((await run(...base, "--provider", "codex", "--models", "model-large,model-small")).status, "idle");
  await permit("model-large");
  await decide({ action: "request", focus: "Compare readings", relay: true });
  assert.equal((await run(...base, "--provider", "codex", "--model", "model-small")).status, "model");
  assert.equal((await board()).review.requests[0].reason, "client");
  assert.deepEqual(programs.calls(), []);
});

for (const provider of ["codex", "claude"]) test(`${provider} doctor and session launch use the subscription and only the authorized review`, posix, async t => {
  const { run, base, decide, board, entry, programs } = await fixture(t);
  const cli = (...args) => run("--provider", provider, ...args);
  assert.equal((await cli("--doctor")).status, "ready");
  assert.equal((await cli(...base)).status, "permission");
  await decide(atStart(provider, "session"));
  assert.equal((await cli(...base)).status, "idle");
  assert.equal(programs.calls("question").length, 0);
  programs.set({ answers: [{ say: { ...finding, suggestions: [{ category: "next", action: "Read a second gauge", goal: "Compare", benefit: "Valid readings", reason: "One sample", items: [entry] }] } }] });
  const result = await cli(...base, "--session", "--model", "model-small", "--models", "model-large");
  assert.equal(result.status, "saved", JSON.stringify(result));
  assert.equal(result.suggestions, 1);
  const { review, items } = await board();
  assert.equal(review.last.assessment, finding.assessment);
  assert.equal(review.requests[0].state, "done");
  assert.deepEqual(review.companions[0].models, ["model-small", "model-large"]);
  assert.equal(items.length, 1);
  const [question] = programs.calls("question");
  assert.equal(question.name, provider);
  assert.equal(question.args[question.args.indexOf("--model") + 1], "model-small");
  assert.deepEqual(question.files, []);
  assert.match(question.input, /Research sample/);
  assert.doesNotMatch(question.input, /snapshot|[a-f0-9-]{36}/);
  assert.doesNotMatch(JSON.stringify(question.args), /Rainfall|Research sample/);
  assert.ok(question.args.includes(provider === "codex" ? "read-only" : "--strict-mcp-config"));
  programs.set({ login: "api" });
  assert.equal((await cli("--doctor")).status, "login");
});

function local(answer, seen = []) {
  return async (url, init) => {
    assert.ok(url.startsWith("http://127.0.0.1:11434/api/"));
    assert.equal(init.redirect, "error");
    if (url.endsWith("/tags")) return Response.json({ models: [
      { name: "local:7b", size: 12 }, { name: "remote", size: 99, remote_model: "unavailable" }, { name: "remote:cloud", size: 50 },
      { name: "second", size: 25, capabilities: ["completion"] }, { name: "embedding", size: 32, capabilities: ["embedding"] },
    ] });
    if (url.endsWith("/show")) return Response.json({ capabilities: ["completion"] });
    assert.ok(url.endsWith("/chat"));
    const packet = JSON.parse(init.body);
    seen.push(packet);
    const content = await answer(packet, init.signal);
    return Response.json({ done: true, message: { content: JSON.stringify(content) } });
  };
}

test("Ollama reports only local models and never follows commands in the reply", async t => {
  const { config, board, decide } = await fixture(t), calls = [];
  const request = local(() => ({ ...finding, command: "add_items" }), calls);
  assert.deepEqual(await companion(options({ doctor: true, provider: "ollama" }), { request }), { status: "ready", models: ["local:7b", "second"] });
  assert.equal((await companion(config({ model: "remote" }), { request })).status, "model");
  assert.deepEqual(calls, []);
  await decide(atStart("ollama"));
  assert.equal((await companion(config(), { request })).status, "invalid");
  const { review, items } = await board();
  assert.equal(items.length, 1);
  assert.equal(review.requests[0].reason, "invalid");
  assert.equal(review.last, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "local:7b");
  assert.equal(calls[0].options.num_predict, 2000);
});

test("watching picks up an explicit request once, with the selected local model", async t => {
  const { config, board, decide } = await fixture(t), calls = [], stop = new AbortController(), statuses = [];
  const request = local(() => finding, calls);
  const assistant = agent_model => decide({ action: "assistant", prompt: "Check rainfall", skills: [], relay: true, provider: "ollama", agent_model });
  await assistant("");
  assert.equal((await companion(config(), { request })).status, "idle");
  await assistant("second");
  await decide({ action: "request", focus: "Compare readings", relay: true });
  const result = await companion(config({ watch: true }), { request, pollMs: 1, signal: stop.signal, report: ({ status }) => {
    statuses.push(status);
    if (statuses.length === 2) stop.abort();
  } });
  assert.equal(result.status, "cancelled");
  assert.deepEqual(statuses, ["saved", "idle"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "second");
  assert.match(calls[0].messages[1].content, /Check rainfall/);
  assert.equal((await board()).review.companions[0].watch, true);
});

test("cancelling on the board aborts an in-flight local request and rejects the late answer", async t => {
  const { config, board, decide } = await fixture(t), entered = Promise.withResolvers();
  await decide(atStart("ollama"));
  const request = local(async (_, signal) => {
    entered.resolve();
    await sleep(5000, null, { signal }).catch(() => {});
    assert.ok(signal.aborted);
    return finding;
  });
  const running = companion(config(), { request, checkMs: 40 });
  await Promise.race([entered.promise, running.then(result => assert.fail(JSON.stringify(result)))]);
  await decide({ action: "cancel" });
  assert.equal((await running).status, "cancelled");
  assert.equal((await board()).review.requests[0].state, "cancelled");
});
