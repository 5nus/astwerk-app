#!/usr/bin/env node
// Stands in for Codex and Claude Code in tests, so that nothing ever uses the
// account of the person who runs them. It takes the same calls, writes down how
// it was called and answers what the test has laid down in its home folder.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url), STATE = "program.json", CALLS = "calls.jsonl";
const read = (home) => JSON.parse(fs.readFileSync(path.join(home, STATE), "utf8")), write = (home, state) => fs.writeFileSync(path.join(home, STATE), JSON.stringify(state));

/** The first pass selects literal passages. Only the independent review can supply the words of a note. */
export function finding(evidence, observation, action, { kind = "error", vision_check, ...more } = {}) {
  return {
    say: { kind, evidence: Array.isArray(evidence) ? evidence : [evidence] },
    review: { kind: kind === "idea" ? "idea" : "problem", observation, action, vision_check },
    ...more,
  };
}

/** Silence, or a legacy free-form reply for testing older clients. */
export const note = (text, refs = []) => ({ say: text === null ? { kind: "silent" } : { text, refs } });

/**
 * Puts the programs into a stand-in home folder. `set` changes what they do from now on: `login` (false, or "api" for an account
 * that pays per request), `models` ([id, name]), `answers` (one per question about a project, then silence), `probe`, and `slow`: milliseconds before each answer.
 */
export function aiPrograms(home, names = ["codex", "claude"]) {
  const bin = path.join(home, ".local", "bin"), calls = path.join(home, CALLS);
  fs.mkdirSync(bin, { recursive: true });
  for (const name of names) fs.symlinkSync(SELF, path.join(bin, name));
  write(home, { login: true, models: [["model-large", "Model Large"], ["model-small", "Model Small"]], answers: [], probe: true });
  return {
    set: (state) => write(home, { ...read(home), ...state }),
    /** How the programs were called: { name, kind, args, env, folder, files, input, pid, child }. */
    // Behind the last line break stands what a program is still writing.
    calls: (kind) => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line)) : []).filter((call) => !kind || call.kind === kind),
    forget: () => fs.rmSync(calls, { force: true }),
  };
}

const say = (value) => process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
async function input() {
  let text = "";
  for await (const part of process.stdin.setEncoding("utf8")) text += part;
  return text;
}
/** The test of a connection asks for a number. The second look may include a vision comparison. */
function wordsFor(text, state, answer) {
  const code = /Prüfcode: (\d+)/.exec(text)?.[1] ?? /\{\\"code\\":(\d+)\}/.exec(text)?.[1];
  if (code) return { code: state.probe ? Number(code) : 1 };
  if (text.includes("Fordere den Prüfcode")) return { read: 1 };
  return answer ? answer.say : state.review ?? { kind: "silent" };
}

async function main(name, home, args) {
  const state = read(home), codex = name === "codex";
  const noteCall = (kind, more) => fs.appendFileSync(path.join(home, CALLS), `${JSON.stringify({ name, kind, args, env: process.env, folder: process.cwd(), files: fs.readdirSync("."), pid: process.pid, ...more })}\n`);
  if (args.includes("status")) {
    noteCall("login");
    const { login } = state;
    if (codex) { say(login === true ? "Logged in using ChatGPT" : login ? "Logged in using an API key - sk-***" : "Not logged in"); process.exitCode = login ? 0 : 1; }
    else say(JSON.stringify({ loggedIn: !!login, authMethod: login === true ? "claude.ai" : "api_key", ...(login === true && { subscriptionType: "max" }) }, null, 2));
    return;
  }
  if (args[0] === "app-server") {
    noteCall("models");
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line), at = Number(params?.cursor ?? 0);
      if (method === "initialize") { say({ method: "news/nobody/asked/for", params: {} }); say({ id, result: { userAgent: "stand-in" } }); }
      // One model per page, so that the list needs several.
      if (method === "model/list") say({ id, result: { data: state.models.slice(at, at + 1).map(([model, displayName, hidden = false]) => ({ model, displayName, hidden })), nextCursor: at + 1 < state.models.length ? String(at + 1) : null } });
    }
    return;
  }
  const text = await input();
  if (args.includes("stream-json")) {
    noteCall("models", { input: text });
    return say({ type: "control_response", response: { subtype: "success", request_id: "models", response: { models: [["default", "Default"], ...state.models].map(([value, displayName, hidden]) => ({ value, displayName, hidden })) } } });
  }
  // `wait`: milliseconds before the answer, `hang`: never answers, `stderr` and `exit`: how it fails, `before`: other lines.
  const kind = /Prüfcode|Gib genau \{\\"code/.test(text) ? "probe" : /mit evidence markierten Stellen/.test(text + args.join(" ")) ? "review" : "question", answer = kind === "question" ? state.answers[0] ?? note(null) : null;
  if (answer) write(home, { ...state, answers: state.answers.slice(1), review: answer.review });
  const child = answer?.hang && spawn("sleep", ["60"], { stdio: "inherit" });
  noteCall(kind, { input: text, child: child?.pid });
  if (child) return;
  await new Promise((done) => setTimeout(done, answer?.wait ?? state.slow ?? 0));
  for (const line of answer?.before ?? []) say(line);
  if (answer?.stderr) process.stderr.write(answer.stderr);
  if (answer?.exit) return void (process.exitCode = answer.exit);
  const words = wordsFor(text, state, answer), result = typeof words === "string" ? words : JSON.stringify(words);
  if (!codex) return say({ type: "result", subtype: "success", is_error: false, result });
  say({ type: "thread.started", thread_id: "stand-in" });
  say({ type: "item.completed", item: { id: "item_0", type: "reasoning", text: "…" } });
  say({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: result } });
  say({ type: "turn.completed", usage: {} });
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) await main(path.basename(process.argv[1]), process.env.HOME, process.argv.slice(2));
