// The inbox holds what lies on the project level without a topic; tasks have
// their own among the to-dos. Suggestions come from the local rules or from a
// connected AI application, and neither moves anything.
import { sharedWords, suggestParent } from "./classify.mjs";
import { now } from "./database.mjs";
import { UserError } from "./errors.mjs";
import { items, topics } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { sha } from "./timeline.mjs";

const unsorted = (entry) => entry.parent === null && entry.kind !== "topic" && entry.kind !== "task";
/** A suggestion holds only while the entry says what it said when it was made. */
const fingerprint = ({ title, body, url }) => sha(`${title}\0${body}\0${url ?? ""}`).slice(0, 16);

export function listInbox(db, id) {
  return db.read(() => {
    const { id: project, rev: revision } = projectOf(db, id);
    const entries = items(db, project), topicIds = new Set(entries.filter(({ kind }) => kind === "topic").map((entry) => entry.id));
    const candidates = topics(db, project).filter((topic) => topicIds.has(topic.id));
    const proposed = new Map(db.all("SELECT data FROM project_suggestions WHERE project_id = ? AND status = 'filing'", project)
      .map(({ data }) => JSON.parse(data)).map((suggestion) => [suggestion.item, suggestion]));
    const suggest = (entry) => {
      const made = proposed.get(entry.id);
      if (made?.seen === fingerprint(entry) && topicIds.has(made.parent))
        return { suggestion: { parent: made.parent, reason: made.reason, actor: made.actor }, source: "assistant" };
      const match = suggestParent(entry, candidates);
      return match ? { suggestion: { parent: match.id, words: sharedWords(entry, candidates.find((topic) => topic.id === match.id)) }, source: "rules" }
        : { suggestion: null, source: null };
    };
    return { revision, items: entries.filter(unsorted).sort((a, b) => b.created.localeCompare(a.created) || b.id - a.id)
      .map((entry) => ({ id: entry.id, ...suggest(entry) })) };
  });
}

/** Notes where a connected AI application would file entries. */
export function suggestFiling(db, id, suggestions, actor) {
  return db.write(() => {
    const { id: project } = projectOf(db, id);
    // Entries of other projects are answered like missing ones, so nothing is told about projects closed to the caller.
    const entries = new Map(items(db, project).map((entry) => [entry.id, entry]));
    for (const suggestion of suggestions) {
      const entry = entries.get(suggestion.id), reason = suggestion.reason.trim();
      if (!entry || !unsorted(entry)) throw new UserError(`Eintrag #${suggestion.id} liegt nicht im Eingang dieses Projekts.`);
      if (entries.get(suggestion.parent)?.kind !== "topic") throw new UserError(`#${suggestion.parent} ist kein Thema dieses Projekts.`);
      if (!reason) throw new UserError("Jeder Vorschlag braucht eine Begründung.");
      db.run(`INSERT INTO project_suggestions VALUES (?,?,?,'filing',NULL,?) ON CONFLICT(project_id, normalized) DO UPDATE SET data = excluded.data, status = 'filing'`,
        `filing:${project}:${entry.id}`, project, `filing:${entry.id}`, JSON.stringify({ item: entry.id, parent: suggestion.parent, reason, actor, at: now(), seen: fingerprint(entry) }));
    }
    return { suggested: suggestions.length, note: "Verschoben wird erst, wenn der Mensch im Eingang zustimmt." };
  });
}
