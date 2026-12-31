// The other ways to a model: Ollama on this computer, and services that take
// an API key. Their addresses are fixed here, so nothing in a request decides
// where the content of a project goes. Keys stay in the keyring of the desktop
// and are typed into one of its windows: neither the browser nor the database
// nor a command line ever sees one.
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import fs from "node:fs";
import { UserError } from "./errors.mjs";
import { discardBody, responseText } from "./response-body.mjs";
import { isObject } from "./values.mjs";

const has = (list, value) => Array.isArray(list) && list.includes(value), bearer = (key) => ({ Authorization: `Bearer ${key}` });
/** The room for an answer also has to hold what many models think before it. */
const ROOM = 8000, chat = (settings) => ({ headers: bearer, path: "/chat/completions", body: (messages) => ({ messages, response_format: { type: "json_object" }, ...settings }), text: ({ choices }) => choices?.[0]?.finish_reason === "stop" && choices[0].message?.content });
/** `fits`: models that answer in text and may be asked for JSON. `text`: the answer, if it is complete. */
const SERVICES = {
  // Models that Ollama only passes on to a cloud are left out.
  ollama: { url: "http://127.0.0.1:11434/api", models: "/tags", ms: 3500, path: "/chat", body: (messages, { reviewNotes = false } = {}) => ({ messages, stream: false, think: false, format: "json", options: { num_ctx: 16_384, num_predict: 850, temperature: reviewNotes ? .1 : .45 } }),
    text: ({ done, done_reason: reason, message }) => done && reason !== "length" && message?.content, fits: ({ id, size, capabilities, remote_model: model, remote_host: host }) => has(capabilities, "completion") && size > 0 && !model && !host && !/cloud$/i.test(id),
    explain: (late) => new UserError(late ? "Ollama antwortet zu langsam." : "Ollama ist nicht erreichbar oder konnte das Modell nicht laden.", 503) },
  openai: { url: "https://api.openai.com/v1", models: "/models", ...chat({ max_completion_tokens: ROOM, store: false }), fits: ({ id }) => /^gpt-(4o|4\.1|[5-9](?:\.\d+)?)(?:-(?:mini|nano|chat-latest|\d{4}-\d{2}-\d{2}))*$/.test(id) },
  anthropic: { url: "https://api.anthropic.com/v1", models: "/models?limit=100", headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }), path: "/messages", body: ([{ content: system }, ...messages]) => ({ system, messages, max_tokens: ROOM }),
    text: ({ stop_reason: reason, content }) => reason === "end_turn" && content?.find?.(({ type }) => type === "text")?.text, fits: ({ id }) => id.startsWith("claude-") },
  openrouter: { url: "https://openrouter.ai/api/v1", models: "/models/user", ...chat({ max_tokens: ROOM, provider: { require_parameters: true } }),
    fits: ({ id, context_length: context, architecture, supported_parameters: parameters }) => !id.endsWith(":batch") && context >= 32_768 && ["input_modalities", "output_modalities"].every((side) => has(architecture?.[side], "text")) && has(parameters, "response_format") },
};
export const NEEDS_KEY = Object.keys(SERVICES).slice(1);
const explained = (late, status) => new UserError(late ? "Zeitlimit des Anbieters erreicht." : [401, 403].includes(status) ? "Zugriff abgelehnt. API-Schlüssel und Berechtigungen prüfen." : [402, 429].includes(status) ? "Guthaben oder Anfragelimit prüfen." : "Anbieter nicht erreichbar oder Modell unterstützt diese Anfrage nicht.", 502);

/** One of the services. `request` stands in for `fetch` in tests. */
export function service(id, key, request = fetch) {
  if (NEEDS_KEY.includes(id) && !/^[!-~]{8,4096}$/.test(key ?? "")) throw new UserError("Bitte einen gültigen API-Schlüssel verbinden.");
  const images = new Set();
  const { url, models, ms = 12_000, headers = () => ({}), path, body, text, fits, explain = explained } = SERVICES[id];
  async function call(path, signal, content) {
    let response, failure;
    try {
      signal.throwIfAborted();
      response = await request(url + path, { method: content ? "POST" : "GET", headers: { ...headers(key), "content-type": "application/json" }, redirect: "error", signal, body: content && JSON.stringify(content) });
      // Only classify small, plain failures from the local runner. A provider
      // can include project text in errors, so never log or relay their wording.
      if (id === "ollama" && content && response.status === 500) {
        failure = "Ollama meldet einen Fehler beim Erstellen der Antwort.";
        const size = Number(response.headers.get("content-length"));
        if (size > 0 && size <= 1024 && !response.headers.has("content-encoding")) {
          const result = JSON.parse(await responseText(response, signal, 1024));
          if (result?.error === "prediction aborted, token repeat limit reached")
            failure = "Ollama hat die Antwort wegen zu vieler Wiederholungen abgebrochen. Falls das erneut passiert, wähle ein anderes Modell.";
        } else discardBody(response.body);
      } else if (!response.ok) discardBody(response.body);
      else {
        const answer = JSON.parse(await responseText(response, signal, 8 * 1024 * 1024));
        if (isObject(answer)) return answer;
      }
    } catch { /* What the other side says could repeat the question or the key. */ }
    if (failure && !signal.aborted) throw new UserError(failure, 502);
    throw explain(signal.aborted, response?.status);
  }
  return {
    async models(signal) {
      const soon = AbortSignal.any([signal, AbortSignal.timeout(ms)]), found = [];
      // Only Anthropic hands out its list in pages.
      for (let next = models, left = 5; next && left; left--) {
        const page = await call(next, soon), rows = page.data ?? page.models;
        if (!Array.isArray(rows)) throw new UserError("Modellliste unlesbar.", 502);
        found.push(...rows.filter(isObject).map((row) => ({ ...row, id: row.id ?? row.name })));
        next = page.has_more && page.last_id && `${models}&after_id=${encodeURIComponent(page.last_id)}`;
      }
      const available = found.filter(row => typeof row.id === "string" && !(key && row.id.includes(key)) && fits(row));
      // Never infer that a text completion model can see a picture from its name.
      images.clear();
      for (const row of available) {
        const supported = id === "ollama" ? has(row.capabilities, "vision") : id === "openrouter" ? has(row.architecture?.input_modalities, "image")
          : has(row.input_modalities, "image") || row.capabilities?.image_input?.supported === true;
        if (supported) images.add(row.id);
      }
      return new Map(available.map((row) => [row.id, row.id]).sort(([a], [b]) => (a < b ? -1 : 1)));
    },
    async ask(model, messages, signal, options) {
      if (!images.has(model) && messages.some(message => message.images?.length || Array.isArray(message.content)))
        throw new UserError("Das Modell meldet keine Bildunterstützung. Das Bild wurde nicht gesendet.");
      const answer = text(await call(path, signal, { model, ...body(messages, options) }));
      if (typeof answer !== "string") throw new UserError("Keine vollständige JSON-Antwort. Bitte anderes Modell testen.", 502);
      return answer;
    },
  };
}

/** The programs of a Linux desktop that keep and ask for keys, or null. */
export function keyTools() {
  const tools = { keys: "/usr/bin/secret-tool", dialog: "/usr/bin/zenity" };
  return (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) && Object.values(tools).every((file) => fs.existsSync(file)) ? tools : null;
}
/** The key of a service, one for every data folder. */
export function keyring({ keys, dialog }, dir, id) {
  const board = hash("sha256", dir, "hex"), entry = ["application", "astwerk-assistant", "board", board, "provider", id];
  const run = (file, args, { input = "", timeout = 15_000, problem = "Schlüsselbund nicht verfügbar.", signal } = {}) => new Promise((done, failed) => {
    // `lookup` ends with 1 if there is no key.
    const child = execFile(file, args, { timeout, signal, maxBuffer: 16_384 }, (error, stdout) => (error && !(args[0] === "lookup" && error.code === 1) ? failed(new UserError(problem)) : done(stdout.trim())));
    child.stdin.on("error", () => {}).end(input);
  });
  return {
    read: () => run(keys, ["lookup", ...entry]),
    prompt: (signal) => run(dialog, ["--password", `--title=Astwerk · API-Schlüssel für ${id}`], { timeout: 120_000, problem: "Schlüsseleingabe abgebrochen.", signal }),
    save: (key) => run(keys, ["store", `--label=Astwerk · ${id} · ${board.slice(0, 8)}`, ...entry], { input: key }),
    remove: () => run(keys, ["clear", ...entry]),
  };
}
