// Codex and Claude Code, the programs through which a ChatGPT or Claude
// subscription answers. They keep the sign-in, Astwerk never sees it. Every
// question starts the program anew: in an empty folder, without tools, without
// the person's own settings and with hardly anything from the environment.
import { fork } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { SHARED, commandOf, findCli } from "./connect.mjs";
import { UserError } from "./errors.mjs";
import { isObject } from "./values.mjs";

/** The programs, each with the model that leaves the choice to it. */
export const STANDARD = { codex: "Codex-Standard", claude: "Claude-Code-Standard" };
export const MODEL = /^[a-z0-9][\w.-]{0,127}$/i;
const LISTING = 12_000, OUTPUT = 512 * 1024, POSIX = process.platform !== "win32", LIMIT = /hit your (?:[\w-]+ )*limit|usage limit|rate.limit.exceeded|quota exceeded|out of extra usage/i;
const set = (settings) => Object.entries(settings).flatMap(([name, value]) => ["-c", `${name}=${JSON.stringify(value)}`]), off = (...features) => features.flatMap((name) => ["--disable", name]);
const linesOf = (text) => text.split("\n").flatMap((line) => { try { return [JSON.parse(line)].flat().filter(isObject); } catch { return []; } }), listed = (value) => (Array.isArray(value) ? value.filter(isObject) : []);

/** Codex tells its models only in a conversation, and only while its input stays open. */
function askForModels(child) {
  const say = (message) => child.stdin.write(`${JSON.stringify(message)}\n`), next = (cursor) => say({ id: ++turn, method: "model/list", params: { limit: 100, includeHidden: false, cursor } });
  let turn = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const [answer] = linesOf(line);
    if (child.stdin.writableEnded || answer?.id !== turn) return; // news nobody asked for
    if (!answer.error && !turn) { say({ method: "initialized" }); next(null); }
    else if (answer.result?.nextCursor && turn < 5) next(answer.result.nextCursor);
    else child.stdin.end();
  });
  say({ id: 0, method: "initialize", params: { clientInfo: { name: "astwerk", version: "1" } } });
}
const CLAUDE = ["-p", "--safe-mode", "--strict-mcp-config", "--tools", "", "--no-session-persistence", "--max-turns", "1", "--permission-mode", "dontAsk", "--setting-sources", "", "--settings", JSON.stringify({ forceLoginMethod: "claudeai", disableAllHooks: true })];
/**
 * `login` asks who is signed in; only a subscription will do, never an account that pays per request. `list` and `question`
 * are arguments and input of a call, `models` and `answer` read what comes back, one JSON object per line.
 */
const PROGRAMS = {
  codex: {
    name: "Codex", login: ["login", "status"], signedIn: (said) => /^Logged in using ChatGPT\s*$/m.test(said),
    list: [["app-server", "--listen", "stdio://", ...set({ model_provider: "openai" }), ...off("plugins", "apps", "hooks")], askForModels],
    models: (lines) => lines.flatMap(({ result }) => listed(result?.data)).map(({ model, displayName, hidden }) => [!hidden && model, displayName]),
    question: (rules, data, model) => [["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--no-subagents", "--json",
      ...set({ forced_login_method: "chatgpt", approval_policy: "never", web_search: "disabled", "skills.include_instructions": false, project_doc_max_bytes: 0, model_reasoning_effort: "low" }),
      ...off("apps", "plugins", "shell_tool", "unified_exec", "hooks", "computer_use", "browser_use", "image_generation", "view_image", "multi_agent", "multi_agent_v2", "in_app_browser", "shell_snapshot"), ...model, "-"], `${rules}\nDaten und bisherige Schritte als JSON:\n${data}`],
    // An item of another kind would mean that Codex used a tool.
    answer: (lines) => lines.some(({ type }) => type === "turn.completed") && !lines.some(({ type, item }) => type === "turn.failed" || (item && !["agent_message", "reasoning", "error"].includes(item.type)))
      && { text: lines.findLast(({ type, item }) => type === "item.completed" && item?.type === "agent_message")?.item.text },
  },
  claude: {
    name: "Claude Code", login: ["auth", "status", "--json"], signedIn: (said) => [/"loggedIn":\s*true/, /"authMethod":\s*"claude\.ai"/, /"subscriptionType":\s*"(?!free")\w/].every((part) => part.test(said)),
    list: [[...CLAUDE, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], `${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`],
    models: (lines) => lines.flatMap(({ type, response }) => (type === "control_response" ? listed(response?.response?.models) : [])).map(({ value, resolvedModel, displayName, hidden }) => [!hidden && value !== "default" && (resolvedModel ?? value), displayName]),
    question(rules, data, model) {
      // Process arguments are visible to other programs. Only the fixed
      // instructions belong there. The final block contains the person's rules.
      const at = rules.indexOf("\n<arbeitsregeln>");
      const system = at < 0 ? rules : rules.slice(0, at) + "\nDer Block <arbeitsregeln> steht am Anfang der Eingabe.";
      const input = at < 0 ? data : rules.slice(at + 1) + "\n" + data;
      return [[...CLAUDE, "--output-format", "json", ...model, "--system-prompt", system], input];
    },
    answer: (lines) => lines.at(-1)?.subtype === "success" && !lines.at(-1).is_error && { text: lines.at(-1).result },
  },
};

/** The system's own values and where the program keeps its sign-in. Everything else could be a key or belong to another session. */
function environment(file, home) {
  const kept = ["USER", "LOGNAME", "TMPDIR", "TEMP", "TMP", "SystemRoot", "SystemDrive", "ProgramData", "ComSpec", "PATHEXT", ...(home ? [] : ["APPDATA", "LOCALAPPDATA", "CODEX_HOME", "CLAUDE_CONFIG_DIR"])], own = home ?? os.homedir();
  return { ...Object.fromEntries(kept.filter((name) => process.env[name]).map((name) => [name, process.env[name]])), HOME: own, USERPROFILE: own, LANG: "C.UTF-8", ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
    PATH: [path.dirname(file), process.env.PATH, ...(POSIX ? [...SHARED, "/usr/bin", "/bin"] : [])].filter(Boolean).join(path.delimiter) };
}
/** Runs a program once: { ok, stdout, all }. When `signal` ends it, everything it started ends too. */
async function run(file, home, [args, input], signal) {
  const late = () => { if (signal.aborted) throw new UserError("Zeitlimit der Abo-Anfrage erreicht.", 504); };
  late();
  const [command, ...first] = commandOf(file), out = { stdout: "", stderr: "" };
  const child = fork(new URL("./assistant-child.mjs", import.meta.url), [], {
    stdio: ["pipe", "pipe", "pipe", "ipc"], execArgv: [], env: environment(file, home), windowsHide: true,
  });
  let stopping = false;
  const end = () => {
    if (stopping) return;
    stopping = true;
    if (child.connected) child.send("stop", () => {});
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  };
  signal.addEventListener("abort", end, { once: true });
  try {
    const code = await new Promise((ended) => {
      child.once("error", ended).once("close", ended);
      child.stdin.on("error", () => {}); // it may end without reading everything
      for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", (text) => { out[name] += text; if (out.stdout.length + out.stderr.length > OUTPUT) end(); });
      child.send({ command, args: [...first, ...args] }, error => { if (error) end(); });
      if (typeof input === "function") input(child); else child.stdin.end(input);
    });
    late();
    return { ok: code === 0 && out.stdout.length + out.stderr.length <= OUTPUT, stdout: out.stdout, all: `${out.stdout}\n${out.stderr}` };
  } finally {
    signal.removeEventListener("abort", end);
    if (child.connected) end();
  }
}

/** The programs of this computer. With `home`, a folder that stands in for the home folder, only programs inside it are ever started. */
export function programs(home) {
  const find = (id) => { const file = findCli(id, home ? { home, env: {} } : {}); return file && (!home || file.startsWith(home + path.sep)) && commandOf(file) ? file : null; };
  return {
    available: () => Object.keys(PROGRAMS).filter(find),
    provider(id) {
      const { name, login, signedIn, list, models, question, answer } = PROGRAMS[id], file = find(id);
      if (!file) throw new UserError(`${name} ist auf diesem Rechner nicht zu finden.`, 409);
      let known;
      const checked = (signal) => (known ??= run(file, home, [login, ""], signal).then(({ ok, all }) => { if (!ok || !signedIn(all)) throw new UserError(`Bitte in ${name} auf diesem Rechner mit dem Abo anmelden und die Modelle neu laden.`); }));
      return {
        /** id → name of the models on offer. The first one leaves the choice to the program. */
        async models(signal) {
          const soon = AbortSignal.any([signal, AbortSignal.timeout(LISTING)]);
          await checked(soon);
          const { ok, stdout } = await run(file, home, list, soon), lines = linesOf(stdout), offered = models(lines).filter(([model]) => typeof model === "string" && MODEL.test(model));
          if (!ok || lines.some(({ error }) => error)) throw new UserError("Modellliste konnte nicht geladen werden.", 502);
          if (!offered.length) throw new UserError("Keine Modelle gefunden. Bitte die lokale Anwendung aktualisieren und die Liste neu laden.", 502);
          return new Map([[STANDARD[id], STANDARD[id]], ...offered.map(([model, label]) => [model, String(label || model)])]);
        },
        /** The answer to a conversation as text. Its content goes through the input: arguments can be seen by other programs. */
        async ask(model, [{ content: rules }, ...messages], signal, { authorize } = {}) {
          await checked(signal);
          authorize?.();
          const { ok, stdout, all } = await run(file, home, question(`Nur ein JSON-Objekt zurückgeben. Keine Werkzeuge verwenden. ${rules}`, JSON.stringify(messages), model === STANDARD[id] ? [] : ["--model", model]), signal), said = ok && answer(linesOf(stdout));
          if (!said) throw LIMIT.test(all) ? new UserError(`${name} meldet ein Nutzungslimit. Nach der Freigabe erneut versuchen. Kein API-Wechsel.`, 429) : new UserError(`${name} konnte die Anfrage nicht abschließen. Anmeldung und Kontingent prüfen.`, 502);
          if (typeof said.text !== "string") throw new UserError(`${name} hat keine Antwort geliefert.`, 502);
          return said.text;
        },
      };
    },
  };
}
