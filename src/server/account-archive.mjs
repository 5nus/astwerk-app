// The download of an account of the online board: the rows of every table as
// one JSON object per line, the attachments beside them and a manifest. The
// projects in it become project documents and so pass every check of an
// import. The rest of an account stays in the archive, and the notes name it.
import { mergeBibliography } from "./bibliography.mjs";
import { UserError } from "./errors.mjs";
import { toItem } from "./items.mjs";
import { MiB } from "./limits.mjs";
import { isObject } from "./values.mjs";

/** An account may hold a thousand entries for each project, so this is far beyond any of them. */
const MOST_ROWS = 1_000_000;
const damaged = () => new UserError("Das Kontoarchiv ist beschädigt oder unvollständig. Bitte erneut herunterladen.", 415);

/** What the manifest says, or null if these are not the files of an account: other folders may hold a manifest.json, too. */
export function accountIn(files) {
  const named = (name) => files.find((file) => file.path === name), manifest = named("manifest.json");
  if (!manifest?.read || !named("projects.jsonl") || manifest.size > 16 * MiB) return null;
  const bytes = manifest.read();
  let value;
  try { value = JSON.parse(bytes); } catch { return null; }
  return isObject(value) && value.format === "astwerk-account" ? value : null;
}

// The online board was less strict in a few places. What does not fit there is
// put right or left out, so that one entry cannot hold up a whole account.

/** It kept lists where text is expected, such as two ISSNs of one journal. */
function literature(value, leaveOut) {
  if (!isObject(value)) return value;
  const fits = (field, given) => { try { mergeBibliography(null, { [field]: given }); return true; } catch { return false; } }, kept = {};
  for (const [field, given] of Object.entries(value)) {
    const joined = Array.isArray(given) && given.every((each) => ["string", "number"].includes(typeof each)) ? given.join(", ") : given;
    if (fits(field, given)) kept[field] = given;
    else if (fits(field, joined)) kept[field] = joined;
    else leaveOut(field);
  }
  return kept;
}
/** Tasks could wait for each other in a circle. The connection that closes it is left out. */
function withoutCircles(links, leaveOut) {
  const after = new Map(), reaches = (from, to) => {
    const seen = new Set([from]);
    for (const id of seen) { if (id === to) return true; for (const next of after.get(id) ?? []) seen.add(next); }
    return false;
  };
  return links.filter((edge) => {
    if (edge.relation !== "blocks") return true;
    if (reaches(edge.to, edge.from)) { leaveOut(edge); return false; }
    if (!after.has(edge.from)) after.set(edge.from, []);
    after.get(edge.from).push(edge.to);
    return true;
  });
}

/** { read: [{ data, report }] for each project that is not in the trash, notes: what stays behind }. */
export function accountProjects(files, { version, counts }, { longest }) {
  if (version !== 1 || !isObject(counts)) throw new UserError("Dieses Kontoarchiv hat ein unbekanntes Format.", 415);
  const byPath = new Map(files.map((file) => [file.path, file])), now = new Date().toISOString();
  const rows = (table) => {
    const file = byPath.get(`${table}.jsonl`), count = counts[table], found = [];
    if (!file || !Number.isSafeInteger(count) || count > MOST_ROWS) throw damaged();
    if (file.size > longest) throw new UserError(`Das Kontoarchiv enthält mehr als ${Math.floor(longest / MiB)} MiB Text.`, 413);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.read());
    // One line at a time: a file with more of them than it admits ends here.
    for (let at = 0, end; at < text.length; at = end + 1) {
      end = text.indexOf("\n", at);
      if (end < 0) end = text.length;
      const row = JSON.parse(text.slice(at, end));
      if (!isObject(row) || found.push(row) > count) throw damaged();
    }
    if (found.length !== count) throw damaged();
    return found;
  };
  // The clock of the server may be a little ahead of this computer.
  const past = (time) => (time > now ? now : time), times = ({ created_at: created, updated_at: updated }) => ({ created: past(created), updated: past(updated) });

  function projectFrom(row, entries, edges) {
    const warnings = [], contents = {};
    const items = entries.map((entry) => {
      const item = { ...toItem(entry), ...times(entry) };
      return { ...item, bibliography: literature(item.bibliography, (field) => warnings.push(`Nicht übernommen: Literaturangabe „${field}“ von „${item.title}“.`)) };
    });
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const { file } of items) if (file !== null) {
      const stored = byPath.get(`files/${file}`);
      if (!stored?.read) throw damaged();
      contents[file] = stored.read;
    }
    const links = withoutCircles(edges.filter((edge) => byId.has(edge.from_id) && byId.has(edge.to_id)).map((edge) => ({ from: edge.from_id, to: edge.to_id, relation: edge.relation })),
      ({ from, to }) => warnings.push(`Nicht übernommen: „${byId.get(from).title}“ blockiert „${byId.get(to).title}“. Die Aufgaben würden im Kreis aufeinander warten.`));
    const { folders, assignments } = JSON.parse(row.todos), topics = items.filter(({ kind }) => kind === "topic").length;
    return {
      data: { format: "astwerk", version: 1, items, links, files: contents,
        project: { name: row.name, ...times(row), vision: row.vision, scratchpad: row.scratchpad, ...(row.archived_at !== null && { archived: past(row.archived_at) }) },
        // What was deleted or is no longer a task kept its place in the folders for its return.
        todos: { folders, assignments: Object.fromEntries(Object.entries(assignments).filter(([task]) => byId.get(Number(task))?.kind === "task")) } },
      report: { notes: items.length - topics, topics, attachments: Object.keys(contents).length, links: links.length, hidden: 0, skipped: [], properties: [], unresolved: [], ambiguous: [], warnings },
    };
  }

  try {
    const projects = rows("projects"), kept = projects.filter((row) => row.trashed_at === null), ids = new Set(kept.map(({ id }) => id)), of = (row) => row.project_id;
    if (!kept.length) throw new UserError("Dieses Kontoarchiv enthält keine Projekte.", 415);
    const items = rows("items"), entries = Map.groupBy(items.filter((row) => row.deleted === null), of), edges = Map.groupBy(rows("links"), of);
    // What conversations led to lies among all other events, in the largest table of all. Only its lines are read.
    const outcomes = () => {
      const bytes = byPath.get("history_events.jsonl")?.read() ?? Buffer.alloc(0), name = "record_project_outcome";
      let number = 0;
      for (let at = bytes.indexOf(name), end; at >= 0; at = bytes.indexOf(name, end)) {
        end = bytes.indexOf("\n", at);
        if (end < 0) end = bytes.length;
        const { operation, outcome } = JSON.parse(bytes.toString("utf8", bytes.lastIndexOf("\n", at) + 1, end));
        if (operation === name && outcome === "ok") number++;
      }
      return number;
    };
    // An answer stands with its request. Older accounts only kept the last one.
    const asked = ({ assistant, delegations = [], requests = [], last }) => (assistant?.prompt ? 1 : 0) + delegations.length + Math.max(requests.length, last ? 1 : 0);
    const some = (table) => (counts[table] ? rows(table) : []), distinct = (table, ...columns) => new Set(some(table).map((row) => JSON.stringify(columns.map((column) => row[column])))).size;
    const left = [["Projekte im Papierkorb", projects.length - kept.length],
      ["Gelöschte Einträge", items.filter((row) => row.deleted !== null && ids.has(row.project_id)).length],
      ["Temporäre Inhalte", counts.temporary_items], ["Eigene Vorlagen", counts.templates],
      ["Projektordner", some("workspace_layout").reduce((sum, row) => sum + JSON.parse(row.layout).folders.length, 0)],
      ["Tagebucheinträge", distinct("journal_editions", "project_id", "day", "entry")], ["Gesprächsergebnisse", outcomes()], ["Arbeitsregeln", distinct("work_rules", "project_id")],
      ["Arbeitsstände von Aufgaben", distinct("task_work", "task")], ["Vorschläge aus dem Kontrollzentrum", counts.project_suggestions],
      ["Aufträge an Assistent und Agenten samt Antworten", some("project_reviews").reduce((sum, row) => sum + asked(JSON.parse(row.state)), 0)], ["Randnotizen des Assistenten", counts.assistant_ink]];
    return {
      read: kept.map((row) => projectFrom(row, entries.get(row.id) ?? [], edges.get(row.id) ?? [])),
      notes: ["Frühere Fassungen", ...left.filter(([, number]) => number > 0).map(([label, number]) => `${label} (${number})`),
        ...["learning.cards", "learning.reads"].some((table) => counts[table]) ? ["Lernstand"] : []],
    };
  } catch (error) {
    // Whatever does not fit the format did not come from an account like this.
    throw error instanceof UserError ? error : damaged();
  }
}
