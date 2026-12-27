// The addresses of the project assistant. Only the app on this computer has
// them, and no AI app gets any of them as a tool.
import { NOTE_ACTIONS, editNote, projectAssistant, restoreNote, view } from "./assistant-runs.mjs";
import { STANDARD } from "./assistant-programs.mjs";
import { NEEDS_KEY } from "./assistant-services.mjs";
import { UserError } from "./errors.mjs";
import { array, choice, flag, id as idOf, object, problemsOf, revision, string } from "./schema.mjs";

const PROVIDER = choice("ollama", ...Object.keys(STANDARD), ...NEEDS_KEY), CHOICE = { provider: PROVIDER, mode: choice("chatbot", "agent"), model: string(200), read: flag }, PLACE = { type: "number", minimum: -1e7, maximum: 1e7 };
const SETTINGS = object({ enabled: flag, ...CHOICE, projects: array(idOf, 10_000) }, ["enabled"]), TEST = object(CHOICE), LIST = object({ provider: PROVIDER }), KEY = object({ provider: choice(...NEEDS_KEY), remove: flag }, ["provider"]);
const ANSWER = object({ allow: flag, project: idOf, generation: revision }, ["allow"]), NOTE = object({ action: choice(...NOTE_ACTIONS), x: PLACE, y: PLACE }, ["action"]), RESTORE = object({ id: idOf });

/** `assistant`: { home, closing } of the app on this computer (app.mjs). */
export function assistantRoutes(on, db, { assistant } = {}) {
  if (!assistant) return;
  const own = projectAssistant(db, assistant);
  const take = (method, path, schema, run) => on(method, path, ({ params, body }) => {
    const problems = problemsOf(schema, body);
    if (problems) throw new UserError(`Ungültige Eingabe: ${problems}`);
    return run(body, ...params);
  });
  on("GET", "/assistant", own.status);
  take("PUT", "/assistant", SETTINGS, own.save);
  take("POST", "/assistant/models", LIST, ({ provider }) => own.models(provider));
  take("POST", "/assistant/key", KEY, own.changeKey);
  take("POST", "/assistant/test", TEST, own.test);
  on("GET", "/assistant/pending", () => ({ request: own.pending() }));
  take("POST", "/assistant/requests/([a-f0-9-]{36})", ANSWER, (body, id) => own.answer(id, body));
  on("GET", "/assistant/:id", ({ params: [id] }) => view(db, id));
  on("POST", "/assistant/:id/analyze", ({ params: [id] }) => own.analyze(id));
  take("PATCH", "/assistant/:id/:id", NOTE, (body, id, note) => editNote(db, id, note, body));
  take("POST", "/assistant/:id/restore", RESTORE, ({ id: note }, id) => restoreNote(db, id, note));
}
