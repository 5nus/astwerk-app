// The project assistant: when a chosen project is opened, a model of the
// person's choice looks at what changed since its last look and may leave a
// note at the map. It is off until they have tested the model, picked projects
// and allowed reading.
import { randomUUID } from "node:crypto";
import { changedFiles, readAttachment, snapshot } from "./assistant-excerpt.mjs";
import { suggestDescription } from "./assistant-description.mjs";
import { inboxAssistant } from "./assistant-inbox.mjs";
import { decodeNote, encodeCurrent, inkRevision, notes } from "./assistant-notes.mjs";
import { assistantSkills } from "./assistant-skills.mjs";
import { STANDARD, programs } from "./assistant-programs.mjs";
import { NEEDS_KEY, keyTools, keyring, service } from "./assistant-services.mjs";
import { probe, think, worthwhile } from "./assistant-talk.mjs";
import { now } from "./database.mjs";
import { UserError, missing } from "./errors.mjs";
import { addItem } from "./items.mjs";
import { currentVision } from "./guidance.mjs";
import { rulesOf } from "./work-rules.mjs";
import { limiter } from "./limiter.mjs";
import { project as projectOf, projects } from "./projects.mjs";
import { prefix } from "./values.mjs";
import { recordEvents } from "./timeline.mjs";

const RUN = 120_000, TEST = 60_000, SHOWN = 3, DAILY = 24;
const refuse = (message, status) => { throw new UserError(message, status); };
/** What the settings show of a failure. Anything unexpected is a defect and only goes to the log. */
function textOf(error) {
  if (error instanceof UserError) return error.message;
  console.error(error);
  return "Modellantwort konnte nicht verarbeitet werden.";
}

// ── What the person allowed ─────────────────────────────────

const parse = (text) => { const value = JSON.parse(text ?? null); return value && { provider: "ollama", ...value }; };
/** `tested` is the choice that passed a test. `generation` grows with every change, so that a run notices one. */
function configuration(db) {
  const { settings, tested, generation = 0 } = db.get("SELECT settings, tested, generation FROM assistant_config") ?? {};
  return { enabled: false, provider: null, mode: "chatbot", model: "", read: false, ideas: false, ...parse(settings), tested: parse(tested), generation };
}
const store = (db, column, value, step) => db.run(`INSERT INTO assistant_config (id, ${column}, generation) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET ${column} = ?1, generation = generation + ?2`, JSON.stringify(value), step);
const same = (one, other) => ["provider", "model", "mode"].every((key) => one?.[key] === other?.[key]);
/** The state of a project that the assistant may read, or undefined. */
const granted = (db, id) => {
  const { enabled, read } = configuration(db);
  return enabled && read ? db.get(`SELECT s.*, p.rev,
    CASE WHEN r.project_id IS NULL THEN 'rev/' || p.rev ELSE coalesce(json_extract(r.state, '$.epoch'), 0) END AS grantVersion
    FROM assistant_state s JOIN projects p ON p.id = s.project_id LEFT JOIN project_reviews r ON r.project_id = p.id
    WHERE p.id = ? AND s.enabled = 1 AND p.trashed_at IS NULL AND p.archived_at IS NULL AND p.ai_access != 'none'`, id) : undefined;
};
const mark = (db, id, columns, ...values) => db.run(`UPDATE assistant_state SET ${columns} WHERE project_id = ?`, ...values, id);

function save(db, { enabled, provider, mode, model, read, projects: chosen, ideas: requested }) {
  const before = configuration(db), ideas = enabled && requested !== undefined ? requested : before.ideas;
  if (enabled) {
    if (!mode || !model || !read) refuse("Bitte Modell, Betriebsart und Leseberechtigung auswählen.");
    if (!same(before.tested, { provider, model, mode })) refuse("Bitte zuerst die Verbindung testen.");
    if (!chosen?.length) refuse("Bitte Projekte auswählen.");
    db.run("UPDATE assistant_state SET enabled = 0");
    for (const id of chosen) {
      const { aiAccess, archived } = projectOf(db, id);
      if (aiAccess === "none") refuse("KI-Zugriff für dieses Projekt gesperrt.", 403);
      if (archived) refuse("Archivierte Projekte analysiert der Assistent nicht.", 409);
      db.run("INSERT INTO assistant_state (project_id, enabled) VALUES (?, 1) ON CONFLICT (project_id) DO UPDATE SET enabled = 1", id);
    }
  }
  const filing = {};
  if (enabled && before.enabled && same(before, { provider, mode, model }))
    for (const id of chosen) if (before.filing?.[id]) filing[id] = before.filing[id];
  store(db, "settings", enabled ? { enabled, provider, mode, model, read, filing, ideas } : { enabled, ideas, provider: before.provider, mode: before.mode, model: before.model, read: false }, 1);
}

// ── Notes at the map ────────────────────────────────────────

const hiddenOf = (db, id) => db.all("SELECT id, text FROM assistant_ink WHERE project_id = ? AND status = 'hidden' ORDER BY id DESC", id)
  .map(({ id, text }) => ({ id, text: decodeNote(text).text }));
const setStatus = (db, note, status) => db.run("UPDATE assistant_ink SET status = ? WHERE id = ?", status, note);
const hideBeyond = (db, id, kept) => db.run("UPDATE assistant_ink SET status = 'hidden' WHERE id IN (SELECT id FROM assistant_ink WHERE project_id = ? AND status = 'visible' ORDER BY id DESC LIMIT -1 OFFSET ?)", id, kept);
/** What the map of a project shows. `pending`: something changed since the last look. */
export function view(db, id) {
  return db.read(() => {
    const { rev } = projectOf(db, id), state = granted(db, id);
    return { inkRevision: inkRevision(db, id, rev), annotations: notes(db, id, { verify: !!state }),
      enabled: !!state, pending: !!state && state.revision !== rev, running: state?.expires > Date.now() };
  });
}
const STATUS = { hide: "hidden", discard: "discarded", todo: "todo", note: "note" };
export const NOTE_ACTIONS = ["move", ...Object.keys(STATUS)];
/** Moves a note, puts it away or turns it into an entry of the project. */
export const editNote = (db, id, note, { action, x, y }) => db.write(() => {
  projectOf(db, id);
  const row = db.get("SELECT text FROM assistant_ink WHERE project_id = ? AND id = ? AND status = 'visible'", id, note) || refuse("Anmerkung nicht mehr verfügbar.", 409);
  const { text, observation, action: step } = decodeNote(row.text);
  const title = prefix((action === "todo" ? step : observation) || text.split(/(?<=[.!?])\s/)[0], 180) || "Ohne Titel";
  if (action === "move") db.run("UPDATE assistant_ink SET x = ?, y = ? WHERE id = ?", x ?? refuse("Ungültige Position."), y ?? refuse("Ungültige Position."), note);
  else setStatus(db, note, STATUS[action]);
  if (["todo", "note"].includes(action)) addItem(db, id, { kind: action === "todo" ? "task" : "note", title, body: title === text ? "" : text });
  return view(db, id);
});
export const restoreNote = (db, id, note) => db.write(() => {
  if (!projectOf(db, id) || !hiddenOf(db, id).some((each) => each.id === note)) throw missing("Anmerkung nicht gefunden.");
  hideBeyond(db, id, SHOWN - 1);
  setStatus(db, note, "visible");
  return { ...view(db, id), hidden: hiddenOf(db, id) };
});

// ── A look at a project ─────────────────────────────────────

function limit(db, id) {
  const { today } = db.get("SELECT count(*) AS today FROM history_events WHERE project_id = ? AND at >= ? AND operation IN ('assistant_annotation', 'assistant_analysis', 'assistant_filing', 'assistant_description')", id, now().slice(0, 10));
  if (today >= DAILY) return `Tagesgrenze erreicht: Dieses Projekt wurde heute schon ${DAILY}-mal analysiert.`;
}
/** Reserves the project, also for other processes, and says what to look at; null if there is nothing to do. */
function claim(db, id) {
  const state = granted(db, id), { rev } = projectOf(db, id);
  if (!state || state.revision === rev || db.get("SELECT 1 FROM assistant_state WHERE expires > ?", Date.now())) return null;
  const before = JSON.parse(state.checkpoint), found = snapshot(db, id), lease = randomUUID();
  if (before ? before.hash === found.checkpoint.hash : !found.items.length && !found.vision.trim()) return void mark(db, id, "revision = ?, error = NULL", rev);
  const reached = limit(db, id);
  if (reached) return void mark(db, id, "error = ?", reached);
  mark(db, id, "lease = ?, expires = ?", lease, Date.now() + RUN + 5000);
  return { ...configuration(db), id, rev, lease, grantVersion: state.grantVersion, state: found, before, notes: notes(db, id, { history: true }) };
}
/** Whether a run may go on; the person can change their mind at any time. */
const holds = (db, { id, lease, generation, state, grantVersion }) => db.read(() => {
  const grant = granted(db, id);
  if (!grant || grant.lease !== lease || grant.expires <= Date.now() || configuration(db).generation !== generation) return false;
  // The revocation trigger changes the project epoch even when access has
  // already been restored. Never continue a previous read under a new grant.
  return !state || grant.grantVersion === grantVersion && rulesOf(db, id).version === state.checkpoint.rules
    && currentVision(db, id).vision_key === state.vision_key;
});
/** Keeps what a run brought and ends it. Only after a success the next one starts from the state this one saw. */
function finish(db, job, note, failure) {
  const { id, rev, mode, lease, state: { checkpoint } } = job, model = job.provider === "ollama" ? job.model : `${job.provider}/${job.model}`;
  let newId;
  if (holds(db, job)) {
    if (failure) mark(db, id, "error = ?", textOf(failure));
    else {
      const encoded = note && encodeCurrent(db, id, job.state, note, note.proof);
      if (encoded) newId = Number(db.run("INSERT INTO assistant_ink (project_id, created_at, model, mode, hash, text, refs, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'visible')", id, now(), model, mode, checkpoint.hash, encoded, JSON.stringify(note.refs)).lastInsertRowid);
      hideBeyond(db, id, SHOWN);
      mark(db, id, "checkpoint = ?, last_success = ?, revision = ?, error = NULL", JSON.stringify(checkpoint), now(), rev);
    }
    recordEvents(db, new Map(), { actor: "Projektassistent", model, channel: "assistant", operation: newId ? "assistant_annotation" : "assistant_analysis",
      visionChecks: newId && note?.visionCheck && new Map([[id, note.visionCheck]]), keys: new Map(), targets: new Map([[id, []]]) }, failure);
  }
  release(db, lease);
  return newId;
}
const release = (db, lease) => db.run("UPDATE assistant_state SET lease = NULL, expires = NULL WHERE lease = ?", lease);

/**
 * The assistant of a data folder. `home` stands in for the home folder: then neither real programs nor the real keyring
 * are used. `closing` ends whatever runs. `request` and `tools` stand in for `fetch` and the programs that keep keys.
 */
export function projectAssistant(db, { home, closing, request, tools = home ? null : keyTools() }) {
  const local = programs(home), vault = (id) => (tools ? keyring(tools, db.dir, id) : refuse("Schlüsselbund nicht verfügbar."));
  const keyOf = async (id) => (NEEDS_KEY.includes(id) ? vault(id).read() : null), open = (id, key) => (STANDARD[id] ? local.provider(id) : service(id, key, request));
  let active = null, newest = null;
  closing.addEventListener("abort", () => { if (active) release(db, active.lease); });

  async function look(job, signal) {
    const { provider, model, state, before } = job, check = () => holds(db, job) || refuse("Freigabe geändert.", 403);
    let note = null, failure = null;
    try {
      const analysis = { ...job, skills: assistantSkills(job.ideas) };
      const source = open(provider, await keyOf(provider));
      if (!(await source.models(signal)).has(model)) refuse("Modell ist nicht mehr verfügbar.");
      const ask = (messages) => check() && source.ask(model, messages, signal, { reviewNotes: true, authorize: check }), read = (item) => check() && readAttachment(db, item);
      for (const item of changedFiles(state, before).slice(0, 2)) await read(item);
      const draft = await think(analysis, ask, read);
      if (draft) note = await worthwhile(analysis, draft, ask);
    } catch (error) { failure = error; }
    if (closing.aborted) refuse("Astwerk wird beendet.", 503);
    const newId = db.write(() => finish(db, job, note, failure));
    return { ...view(db, job.id), newId };
  }
  /** One run at a time. Only the project that was opened last waits for its turn; others are looked at when they are opened again. */
  async function analyze(id) {
    const turn = newest = {};
    while (active && active.id !== id && newest === turn) await active.ended;
    if (closing.aborted) refuse("Astwerk wird beendet.", 503);
    const job = active || newest !== turn ? null : db.write(() => claim(db, id));
    if (!job) return view(db, id);
    const stop = new AbortController(), run = look(job, AbortSignal.any([closing, stop.signal, AbortSignal.timeout(RUN)])).finally(() => { active = null; });
    active = { id, lease: job.lease, stop, ended: run.catch(() => {}) };
    return run;
  }

  // Share the analysis lease, cancellation, limits and provider. Preparing
  // an unreadable file or sorting an existing topic never calls a model.
  async function filingRun(id, current, work, operation = "assistant_filing", targets = []) {
    while (active) await active.ended;
    if (closing.aborted) refuse("Astwerk wird beendet.", 503);
    const lease = randomUUID(), stop = new AbortController();
    const signal = AbortSignal.any([closing, stop.signal, AbortSignal.timeout(RUN)]);
    const { provider, model, generation } = db.write(() => {
      const state = current();
      if (db.get("SELECT 1 FROM assistant_state WHERE expires > ?", Date.now())) refuse("Analyse läuft bereits. Bitte später erneut versuchen.", 429);
      mark(db, id, "lease = ?, expires = ?", lease, Date.now() + RUN + 5000);
      return state;
    });
    const check = () => {
      if (signal.aborted || !holds(db, { id, generation, lease })) refuse("Freigabe geändert.", 403);
      current();
    };
    let source;
    const ask = async messages => {
      check();
      if (!source) {
        db.write(() => {
          check();
          const reached = limit(db, id);
          if (reached) throw new UserError(reached, 429, "TEMPORARY_FAILURE", { resume: Date.parse(now().slice(0, 10)) + 86_400_000 });
          recordEvents(db, new Map(), { actor: "Projektassistent", model: provider === "ollama" ? model : `${provider}/${model}`,
            channel: "assistant", operation, keys: new Map(), targets: new Map([[id, targets]]) });
        });
        source = open(provider, await keyOf(provider));
        check();
        if (!(await source.models(signal)).has(model)) refuse("Modell ist nicht mehr verfügbar.");
      }
      check();
      return source.ask(model, messages, signal, { authorize: check });
    };
    const run = Promise.resolve().then(() => work(ask)).then(result => { check(); return result; }).finally(() => {
      active = null;
      if (!closing.aborted) release(db, lease);
    });
    active = { id, lease, stop, ended: run.catch(() => {}) };
    return run;
  }
  const filing = inboxAssistant(db, { configuration, granted, run: filingRun, closing,
    cancel(id) { if (active?.id === id) active.stop.abort(); },
    busy: id => !!active && (!id || active.id === id) });

  async function models(id) {
    const list = { models: [], modelLabels: {}, connected: false, error: null };
    try {
      const key = await keyOf(id);
      if (key === "") return list; // the next step is to connect one
      const known = await open(id, key).models(closing);
      return { ...list, models: [...known.keys()], modelLabels: Object.fromEntries(known), connected: true };
    } catch (error) { return { ...list, error: textOf(error) }; }
  }
  /** What the settings show at once. Asking a provider for its models can take a while and is left to them. */
  function status() {
    const { tested, generation, filing: grants, ...settings } = configuration(db), subscriptions = local.available();
    settings.provider ??= subscriptions[0] ?? "ollama";
    const analyses = db.all("SELECT project_id AS project, enabled, last_success AS lastSuccess, error, expires FROM assistant_state JOIN projects p ON p.id = project_id WHERE trashed_at IS NULL")
      .map(({ expires, ...state }) => ({ ...state, running: expires > Date.now(), hiddenNotes: hiddenOf(db, state.project),
        ...(grants?.[state.project] && filing.status(state.project).automatic && { automatic: true }) }));
    return { ...settings, cloudAvailable: !!tools, subscriptions, testedAt: same(tested, settings) ? tested.at : null, projects: analyses.filter(({ enabled }) => enabled).map(({ project }) => project), analyses };
  }
  /** Asks the model for a number, without any content of a project. */
  async function check({ provider, model, mode }) {
    const signal = AbortSignal.any([closing, AbortSignal.timeout(TEST)]), source = open(provider, await keyOf(provider));
    if (!(await source.models(signal)).has(model)) refuse("Modell nicht verfügbar.");
    try { await probe(mode, (messages) => source.ask(model, messages, signal)); } catch (error) { refuse(textOf(error), 502); }
    return { provider, model, mode, at: now() };
  }
  const change = (settings) => { save(db, settings); active?.stop.abort(); filing.watch(); };

  /** The request of a program that wants to become the assistant, as the person has to see it. */
  function pending() {
    const open = db.all("SELECT provider, id, project, model, mode, expires FROM assistant_requests WHERE expires > ? ORDER BY expires", Date.now()), asked = open.length && open.find(({ provider }) => local.available().includes(provider));
    if (!asked) return null;
    const { enabled, provider, model, mode, generation } = configuration(db);
    return { ...asked, model: asked.model || (provider === asked.provider && model) || STANDARD[asked.provider], generation, active: enabled ? { provider, model, mode } : null,
      projects: projects(db).filter(({ aiAccess, archived }) => aiAccess !== "none" && !archived).map(({ id, name }) => ({ id, name })) };
  }
  async function answer(requestId, { allow, project, generation }) {
    const asked = pending(), done = () => db.run("DELETE FROM assistant_requests WHERE id = ? AND expires > ?", requestId, Date.now()).changes;
    if (asked?.id !== requestId) refuse("Anfrage abgelaufen oder bereits beantwortet.", 409);
    if (allow && (asked.generation !== generation || !asked.projects.some(({ id }) => id === project))) refuse("Bitte Projekt und Freigabe erneut prüfen.", 409);
    const chosen = asked.projects.map(({ id }) => id).filter((id) => granted(db, id)), known = same(asked.active, asked);
    // Declined, or allowed before: then nothing has to be tested.
    if (!allow || (known && chosen.includes(project))) { done(); return { enabled: allow }; }
    if (!known && chosen.some((id) => id !== project)) refuse("Andere Projekte verwenden bereits eine andere Konfiguration. Bitte unter „Deine KI“ prüfen.", 409);
    const tested = await check(asked);
    return db.write(() => {
      if (configuration(db).generation !== generation || !done()) refuse("Anfrage oder Konfiguration hat sich geändert.", 409);
      store(db, "tested", tested, 0);
      change({ ...asked, enabled: true, read: true, projects: [...new Set([project, ...chosen])] });
      return { enabled: true };
    });
  }
  async function changeKey({ provider, remove = false }) {
    const keys = vault(provider), free = () => { const { enabled, provider: used } = configuration(db); if (enabled && used === provider) refuse("Vor einem Schlüsselwechsel bitte den Assistenten deaktivieren."); };
    free();
    const key = remove ? null : await keys.prompt(closing), known = remove ? new Map() : await service(provider, key, request).models(closing);
    if (!remove && !known.size) refuse("Keine passenden Textmodelle verfügbar.");
    free();
    if (configuration(db).tested?.provider === provider) store(db, "tested", null, 0);
    await (remove ? keys.remove() : keys.save(key));
    return { connected: !remove, models: [...known.keys()] };
  }

  // Tests, keys and answers change what counts as tested, so only one of them runs at a time.
  const alone = limiter(1, 0, "Analyse läuft bereits. Bitte später erneut versuchen.", { status: 429 });
  return {
    describe: (id, request) => suggestDescription(db, id, request, { configuration, granted, run: filingRun }),
    filing, status, models, analyze, pending, save(settings) { db.write(() => change(settings)); return status(); },
    changeKey: (input) => alone(() => changeKey(input)), answer: (id, input) => (input.allow ? alone(() => answer(id, input)) : answer(id, input)), // a no also ends the test of a yes
    test: (choice) => alone(async () => { const tested = await check(choice); store(db, "tested", tested, 0); return { testedAt: tested.at }; }),
  };
}
