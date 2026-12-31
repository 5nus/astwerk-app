// The addresses of the project assistant. Only the app on this computer has
// them, and no AI app gets any of them as a tool.
import { assistantChecks } from "./assistant-checks.mjs";
import { NOTE_ACTIONS, editNote, projectAssistant, restoreNote, view } from "./assistant-runs.mjs";
import { STANDARD } from "./assistant-programs.mjs";
import { NEEDS_KEY } from "./assistant-services.mjs";
import { UserError } from "./errors.mjs";
import { array, choice, flag, id as idOf, object, problemsOf, revision, string, token } from "./schema.mjs";
import { PAGE } from "./task-filing.mjs";

const PROVIDER = choice("ollama", ...Object.keys(STANDARD), ...NEEDS_KEY), CHOICE = { provider: PROVIDER, mode: choice("chatbot", "agent"), model: string(200), read: flag }, PLACE = { type: "number", minimum: -1e7, maximum: 1e7 };
const SETTINGS = object({ enabled: flag, ideas: flag, ...CHOICE, projects: array(idOf, 10_000) }, ["enabled"]), TEST = object(CHOICE), LIST = object({ provider: PROVIDER }), KEY = object({ provider: choice(...NEEDS_KEY), remove: flag }, ["provider"]);
const ANSWER = object({ allow: flag, project: idOf, generation: revision }, ["allow"]), NOTE = object({ action: choice(...NOTE_ACTIONS), x: PLACE, y: PLACE }, ["action"]), RESTORE = object({ id: idOf });
const BASE = { expected_revision: revision, generation: revision };
const GRANT = object({ ...BASE, enabled: flag, confirmed: flag });
const PREVIEW = object({ ...BASE, use_model: flag, offset: revision }, [...Object.keys(BASE), "use_model"]);
const APPLY = object({ token, expected_revision: revision, confirmed: flag, selected: array(idOf, PAGE, 1), request_id: string(128) },
  ["token", "expected_revision", "confirmed", "selected"]);

/** `assistant`: { home, closing } of the app on this computer (app.mjs). */
export function assistantRoutes(on, db, { assistant } = {}) {
  if (!assistant) return;
  const own = projectAssistant(db, assistant);
  own.filing.watch();
  const take = (method, path, schema, run) => on(method, path, ({ params, body }) => {
    const problems = problemsOf(schema, body);
    if (problems) throw new UserError(`Ungültige Eingabe: ${problems}`);
    return run(body, ...params);
  });
  on("GET", "/assistant", own.status);
  on("GET", "/assistant/checks", () => assistantChecks(db));
  take("PUT", "/assistant", SETTINGS, own.save);
  take("POST", "/assistant/models", LIST, ({ provider }) => own.models(provider));
  take("POST", "/assistant/key", KEY, own.changeKey);
  take("POST", "/assistant/test", TEST, own.test);
  on("GET", "/assistant/pending", () => ({ request: own.pending() }));
  take("POST", "/assistant/requests/([a-f0-9-]{36})", ANSWER, (body, id) => own.answer(id, body));
  on("GET", "/assistant/:id", ({ params: [id] }) => view(db, id));
  on("GET", "/assistant/:id/filing", ({ params: [id] }) => own.filing.status(id));
  take("POST", "/assistant/:id/description", object({ ...BASE, item: idOf, item_revision: idOf, confirmed: flag }),
    async (body, id) => ({ suggestion: await own.describe(id, body) }));
  take("PUT", "/assistant/:id/filing", GRANT, (body, id) => own.filing.permission(id, body));
  take("POST", "/assistant/:id/filing/retry", object(BASE), (body, id) => own.filing.retry(id, body));
  take("POST", "/assistant/:id/filing/preview", PREVIEW, (body, id) => own.filing.preview(id, body));
  take("POST", "/assistant/:id/filing/apply", APPLY, (body, id) => own.filing.apply(id, body));
  on("POST", "/assistant/:id/analyze", ({ params: [id] }) => own.analyze(id));
  take("PATCH", "/assistant/:id/:id", NOTE, (body, id, note) => editNote(db, id, note, body));
  take("POST", "/assistant/:id/restore", RESTORE, ({ id: note }, id) => restoreNote(db, id, note));
}
