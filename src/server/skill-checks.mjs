// What Astwerk can see for itself after an AI application wrote: deviations
// from the working standard that need no judgement. They are hints to the AI
// that wrote. Whether something is wrong depends on what the person wanted.
import { factsIn, factsLost } from "./facts.mjs";
import { END, halfSentences } from "./half-sentences.mjs";
import { remarkTexts } from "./structure.mjs";
import { prefix, quoted, signed } from "./values.mjs";
import { mentions } from "../shared/references.mjs";
import { pathOf, remarksOn, saysNoMore, topicOf } from "../shared/structure.mjs";

const IDENTIFIER = [
  /^\s*\[?[A-Z]{1,3}\d{1,4}(?:[-./_][A-Z]{0,3}\d{1,4})*\]?\s*[:\-–—|/)]\s+/u,
  /\b(?:decision|entscheidung|open question|offene frage|question|frage|task|aufgabe|item|ticket|phase|step|schritt|epic|story)\s*#?[A-Z]?\d{1,4}\b/iu,
  /^\s*[[(]?P[0-4][\])]?\s*[:\-–—|]?\s+/u,
  // T-101 and PROJ-42 are tickets; ISO-9001 and GPT-5 are what the thing is called.
  /^\s*\[?(?!(?:ISO|DIN|EN|IEC|RFC|CVE|GPT|SHA|TLS|USB|EU)-)[A-Z]{1,6}-\d{2,5}\b/u,
];
export const hasIdentifier = (title = "") => IDENTIFIER.some((pattern) => pattern.test(title));

const THIN = 40, EXPLAINS = ["note", "document"], MOST = 5;
const textOf = ({ body }) => (body ?? "").trim(), thin = (entry) => !entry.file && textOf(entry).length < THIN;
const MANY = 5, NAMED = 12, wordsOf = ({ title, body, url }) => `${title}\n${body ?? ""}\n${url ?? ""}`;
/**
 * What entries said exactly and nobody can find any more. In a single text a
 * figure may well go, for it changes with the matter. Whoever words many anew
 * is not out to change any. An address or a name counts as kept if any entry
 * still has it, and a project too large to be read is not asked about.
 */
function forgotten(written, others) {
  const reworded = written.filter(({ before, entry }) => before && wordsOf(before) !== wordsOf(entry)), found = reworded.map(({ before, entry }) => ({ entry, lost: factsLost(wordsOf(before), wordsOf(entry)).filter(([, kind]) => kind !== "mention" && (kind !== "figure" || reworded.length >= MANY)) })).filter(({ lost }) => lost.length);
  if (!found.length) return found;
  const all = written.map(({ entry }) => wordsOf(entry)).join("\n"), figures = factsIn(all), rest = others(written[0].entry.project, new Set(written.map(({ entry }) => entry.id)));
  if (rest === null) return [];
  return found.map(({ entry, lost }) => ({ entry, lost: lost.filter(([fact, kind]) => (kind === "figure" ? !figures.has(fact) : !all.includes(fact) && !rest.includes(fact))).map(([fact]) => fact) })).filter(({ lost }) => lost.length);
}
/** The half sentences this call has brought in, if they shape the text: two or more, and at least every fourth. */
function halfOnes(entry, before) {
  const { all, half } = halfSentences(textOf(entry)), known = new Set(before && half.length ? halfSentences(textOf(before)).half : []), fresh = half.filter((sentence) => !known.has(sentence));
  return fresh.length > 1 && half.length >= all.length / 4 ? fresh : [];
}

const GROUP = 3, NEARLY_ALL = .8, SENDABLE = 200;
/**
 * Topics that are gone or stand for something else now, each with its tasks, if
 * nothing shows any more that these belonged together. "Open questions" is not
 * missed: a task to find something out says so itself.
 */
function scattered(dissolved, moved, view, todos) {
  const found = [];
  for (const [topic, title] of dissolved) {
    if (saysNoMore(title)) continue;
    const tasks = moved.filter(({ before, entry }) => before?.parent === topic && entry.kind === "task" && view.nodes.has(entry.id)).map(({ entry }) => entry.id), held = new Map();
    // Still in one branch, or in one to-do folder: that is where somebody sees it.
    for (const id of tasks) for (const mark of new Set([...pathOf(view.nodes.get(id)).map(({ entry }) => entry.id), ...todos.of(id)])) held.set(mark, (held.get(mark) ?? 0) + 1);
    if (tasks.length >= GROUP && new Set(tasks.map((id) => topicOf(view.nodes.get(id)))).size > 1 && Math.max(0, ...held.values()) < tasks.length * NEARLY_ALL) found.push({ title, tasks });
  }
  return found;
}

/** The steps that put the tasks of such a topic into a folder of its name, ready to be sent: what has to be put together first is easily left out. */
const filing = ({ title, tasks }, { folder }) => { const { id, known } = folder(title); return [...(known ? [] : [{ op: "create_folder", folder: id, name: title, container: null }]), { op: "add_to_folder", folder: id, ids: tasks }]; };

/**
 * What one call has changed, as a call collects it: `created` entries, `updated`
 * pairs of { before, after }, those `gone` to the trash and the names of new
 * to-do `folders`. `copied` marks what was there before and was not written now. → [{ rule, ids, text }]. In a preview
 * the numbers of new entries are not final yet, so only titles are named.
 * `todos` answers the to-do folders of a project, { names, of(task) },
 * `outline` how it is arranged now, and `others` what its entries say except
 * for some, all by its ID.
 */
export function checkChanges({ created, updated, gone = [], folders = [] }, { preview = false, todos = () => null, outline = () => null, others = () => "" } = {}) {
  // An entry that was touched several times counts once, as it is now.
  const entries = new Map(created.map((entry) => [entry.id, { entry, copied: entry.copied }])), found = [];
  for (const { before, after, copied } of updated) entries.set(after.id, { before, copied, ...entries.get(after.id), entry: after });
  const all = [...entries.values()], written = all.filter(({ copied }) => !copied), added = written.filter(({ before }) => !before).map(({ entry }) => entry);
  // A note the person wants done after all becomes a task and needs what a task needs.
  const turned = written.filter(({ before, entry }) => entry.kind === "task" && before && before.kind !== "task").map(({ entry }) => entry);
  const names = (list) => list.slice(0, MOST).map(({ id, title }) => `${quoted(title)}${preview ? "" : ` (#${id})`}`).join(", ") + (list.length > MOST ? ` und ${list.length - MOST} weitere` : "");
  const add = (rule, list, text) => { if (list.length) found.push({ rule, ids: list.map(({ id }) => id), text: text(names(list)) }); };

  const lost = written.filter(({ before, entry }) => before && textOf(before).length >= 80 && textOf(entry).length < textOf(before).length * .6);
  add("text-loss", lost.map(({ entry }) => entry), (which) => `Deutlich kürzer als vorher: ${which}. body ersetzt den ganzen Text. Prüfe, ob etwas fehlt, das bleiben sollte.`);

  const missing = forgotten(written, others);
  if (missing.length) found.push({ rule: "facts-lost", ids: missing.map(({ entry }) => entry.id), text: `Genaue Angaben, die vorher dastanden, fehlen jetzt: ${missing.slice(0, NAMED).map(({ entry, lost }) => `${quoted(entry.title)}${preview ? "" : ` (#${entry.id})`} ohne ${lost.slice(0, MOST).map((fact) => quoted(fact, 120)).join(", ")}${lost.length > MOST ? ` und ${lost.length - MOST} weitere` : ""}`).join("; ")}${missing.length > NAMED ? `; und ${missing.length - NAMED} weitere Einträge` : ""}. Was noch stimmt, gehört zurück in den Text, am besten ans Ende. Was überholt ist, bleibt weg.` });

  const halves = written.map(({ before, entry }) => ({ entry, half: halfOnes(entry, before) })).filter(({ half }) => half.length);
  add("half-sentences", halves.map(({ entry }) => entry), (which) => `Halbe Sätze: ${which}. Zum Beispiel ${quoted(halves[0].half[0], 120)}. Schreibe ganze Sätze mit Subjekt und Verb, die auch versteht, wer dieses Gespräch nicht kennt.`);

  add("no-text", [...added, ...turned].filter((entry) => entry.kind === "task" && thin(entry)), (which) => `Ohne erklärenden Text: ${which}. Schreibe dazu, worum es geht und was bekannt ist. Was du nicht weißt, erfinde nicht, sondern frage danach.`);

  // Astwerk knows this only once it is saved, and only a project with folders of its own can lack one.
  const tasks = preview ? [] : [...added.filter(({ kind }) => kind === "task"), ...turned], list = tasks.length && todos(tasks[0].project);
  add("no-folder", list?.names ? tasks.filter(({ id }) => !list.of(id).length) : [], (which) => `In keinem To-do-Ordner: ${which}. Dieses Projekt hat ${list.names}. Passt einer davon, ordne die Aufgabe mit update_item und folder ein.`);

  const idle = folders.filter((name) => typeof name === "string" && saysNoMore(name));
  if (idle.length) found.push({ rule: "folder-by-kind", ids: [], text: `Ein To-do-Ordner namens ${idle.map((name) => quoted(name)).join(" oder ")} sagt nur, was jede Aufgabe darin schon selbst sagt. Lege die Aufgaben in einen Ordner ihrer Sache oder in keinen, dann stehen sie bei ihrem Thema.` });

  const crumbs = added.filter((entry) => EXPLAINS.includes(entry.kind) && thin(entry));
  add("fragmentation", crumbs.length > 2 ? crumbs : [], (which) => `${crumbs.length} neue Einträge fast ohne Text: ${which}. Erkläre Zusammengehöriges lieber in einer Notiz.`);

  add("title-identifier", written.filter(({ before, entry }) => !entry.file && entry.title !== before?.title && hasIdentifier(entry.title)).map(({ entry }) => entry),
    (which) => `Nummer, Priorität oder Phase im Titel: ${which}. Ein Titel nennt die Sache; Kennungen gehören in den Text.`);

  // Topics alone are a structure to be filled later. Beside other entries an empty one is left over.
  const bare = added.filter((entry) => entry.kind === "topic" && !textOf(entry) && !all.some((other) => other.entry.parent === entry.id));
  add("empty-topic", added.some(({ kind }) => kind !== "topic") ? bare : [], (which) => `Unter diesen neuen Themen steht noch nichts: ${which}.`);

  const ids = (list) => new Set(list.map(({ entry }) => entry.id)), moved = all.filter(({ before, entry, copied }) => (before ? before.parent !== entry.parent : copied));
  const renamed = new Map(written.filter(({ before, entry }) => before && before.title !== entry.title).map(({ before, entry }) => [entry.id, before.title]));
  const touched = { fresh: ids(written.filter(({ before }) => !before)), moved: ids(moved), renamed, left: new Map() };
  const view = touched.fresh.size + touched.moved.size + touched.renamed.size ? outline(all[0].entry.project) : null;
  if (!view) return found;
  // What only went into a subtopic has not left its topic.
  for (const { before, entry } of moved) if (before && !(view.nodes.has(entry.id) && pathOf(view.nodes.get(entry.id)).some((node) => node.entry.id === before.parent))) touched.left.set(before.parent, (touched.left.get(before.parent) ?? 0) + 1);
  const filed = moved.length ? todos(all[0].entry.project) : null, apart = filed ? scattered(new Map([...gone.filter(({ kind }) => kind === "topic").map(({ id, title }) => [id, title]), ...renamed]), moved, view, filed) : [];
  if (apart.length) found.push({ rule: "scattered", ids: apart.flatMap(({ tasks }) => tasks), text: `Diese Themen gibt es so nicht mehr, und ihre Aufgaben stehen jetzt an verschiedenen Stellen: ${apart.map(({ title, tasks }) => `${quoted(title)} (${tasks.length} Aufgaben)`).join(", ")}. Dass sie zusammengehörten, sieht man ihnen nicht mehr an. Stand ein Titel für eine Art von Arbeit oder einen Zeitpunkt, gehört zum Auflösen ein To-do-Ordner dieses Namens, auch wenn niemand Ordner erwähnt hat.${apart.flatMap(({ tasks }) => tasks).length > SENDABLE ? " Lege ihn mit create_folder an und gib die Aufgaben mit add_to_folder hinein." : ` Diese Schritte tun das: ${apart.map((each) => JSON.stringify(filing(each, filed)).slice(1, -1)).join(",")}`}` });
  return [...found, ...remarkTexts(remarksOn(view, touched), { ids: !preview })];
}

const READ = 1_000_000, CITED = 3, ALIKE = 3, ALL = 80;
/** A document somebody names by its file, with the folder or without. Code and addresses are something else. */
const DOCUMENTS = /(?<![\p{L}\d/._-])(?:[\p{L}\d._-]+\/)*[\p{L}\d._-]*[\p{L}\d_-]\.(?:pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|md|txt)(?![\p{L}\d/])/giu;
/** "Source: …", "Still open: …": a form filled in, not a sentence. */
const LABELLED = /^\p{Lu}[\p{L}-]*(?: [\p{L}-]+){0,2}:\s+\S/u, jotted = (text) => { const { all, half } = halfSentences(text); return half.length > 0 || all.some((sentence) => LABELLED.test(sentence)); };
/** What only a specialist can read: code, an address, a path, a name with a hump or an underscore, a commit. */
const TECHNICAL = /`[^`]+`|https?:|(?<![\p{L}\d])(?:[\p{L}\d._~-]+\/)+[\p{L}\d._-]+\.\p{Ll}{1,5}(?!\p{L})|(?<![\p{L}\d_])\p{Ll}+(?:_\p{Ll}+|\p{Lu}\p{Ll}+)+(?![\p{L}\d_])|(?<![\p{L}\d])(?=[a-f]*\d)(?=\d*[a-f])[a-f\d]{7,40}(?![\p{L}\d])/u;
/** The first two sentences of a text. A plain one in front of a report for specialists does not make it plain. */
const beginning = (text) => { const line = text.split("\n", 20).map((each) => each.replace(/^\s*(?:#+|[-*+>]|\d+[.)])\s+/, "").trim()).find(Boolean) ?? ""; return prefix(line, 500).split(END, 2).join(". "); };
/** "This topic is about tickets" says nothing about tickets. */
const ABOUT_ITSELF = /^(?:hier(?:her|hin|zu|in|von|unter|um)?|(?:in )?diese[rms]? (?:thema|bereich|ast|abschnitt|unterthema)|here|(?:in )?this (?:topic|branch|section|area))(?!\p{L})/iu;
const isProof = ({ kind, file }) => kind === "source" || kind === "document" || !!file, lastPart = (name) => name.split("/").at(-1).toLowerCase(), numbers = (ids) => ids.slice(0, ALL).map((id) => `#${id}`).join(", ") + (ids.length > ALL ? ` und ${ids.length - ALL} weitere` : "");
/**
 * What the texts of a project show when somebody wants them better: which are
 * jotted down, which begin with names for specialists, which topics speak of
 * themselves, which documents are only known by name and which stand there
 * without anything that leads to them. It takes what `textsOf` answers.
 * → [{ rule, ids, text }]
 */
export function checkTexts({ entries, links, inside }) {
  const found = [], half = [], technical = [], itself = [], cited = new Map(), here = new Set(entries.flatMap(({ fileName }) => (fileName ? [fileName.toLowerCase()] : []))), pointed = new Set(links.flatMap(({ from, to }) => [from, to]));
  let read = 0;
  for (const entry of entries) {
    for (const id of mentions(entry.body)) if (id !== entry.id) pointed.add(id);
    if ((read += entry.body.length) > READ) continue;
    if (inside(entry)) {
      if (jotted(entry.body)) half.push(entry.id);
      if (entry.kind === "topic") { if (ABOUT_ITSELF.test(entry.body.trimStart())) itself.push(entry.id); } else if (TECHNICAL.test(beginning(entry.body))) technical.push(entry.id);
    }
    for (const name of new Set(entry.body.match(DOCUMENTS) ?? [])) { const key = lastPart(name), known = cited.get(key) ?? { name, by: new Set() }; if (name.length > known.name.length) known.name = name; known.by.add(entry); cited.set(key, known); }
  }
  if (half.length) found.push({ rule: "half-sentences", ids: half, text: `Halbe Sätze oder Stichworte stehen in ${half.length === 1 ? "einem Text" : `${half.length} Texten`}: ${numbers(half)}.` });
  if (technical.length) found.push({ rule: "technical", ids: technical, text: `Mit Namen aus der Technik beginnt ${technical.length === 1 ? "ein Text" : `der Text von ${technical.length} Einträgen`}: ${numbers(technical)}. Schon die ersten beiden Sätze sagen in Alltagsworten, was passiert und warum. Die Namen kommen zum Schluss.` });
  if (itself.length >= ALIKE) found.push({ rule: "about-itself", ids: itself, text: `${itself.length} Themen beschreiben sich selbst statt ihre Sache ("Hier geht es um …"): ${numbers(itself)}. Beginne mit der Sache, zum Beispiel "Besucher kaufen ihre Karten online oder am Eingang".` });
  // Once a source or a document names it, somebody finds out there what it is.
  const absent = Array.from(cited, ([key, { name, by }]) => ({ key, name, ids: Array.from(by, ({ id }) => id), known: [...by].some(isProof), asked: [...by].some(inside) })).filter(({ key, ids, known, asked }) => ids.length >= CITED && asked && !known && !here.has(key)).sort((a, b) => b.ids.length - a.ids.length);
  if (absent.length) found.push({ rule: "cited", ids: absent.flatMap(({ ids }) => ids), text: `Nur dem Namen nach bekannt sind Dokumente, auf die sich mehrere Einträge stützen: ${absent.map(({ name, ids }) => `${quoted(name, 120)} (${numbers(ids)})`).join("; ")}.` });
  const alone = entries.filter((entry) => isProof(entry) && inside(entry) && !pointed.has(entry.id)).map(({ id }) => id);
  if (alone.length) found.push({ rule: "alone", ids: alone, text: `Zu diesen Quellen, Dokumenten und Dateien führt weder eine Verbindung noch ein Verweis in einem Text: ${numbers(alone)}.` });
  return found;
}
/** `left`: the application has just made several texts better and learns which of them are still to come. */
export const textsText = (hints, { left = false } = {}) => [`Hinweise von Astwerk ${left ? "zu dem, was an Texten und Belegen noch übrig ist" : "zu den Texten und Belegen"} (automatisch geprüft, keine Fehlermeldung):`,
  signed([...hints.map(({ text }) => `- ${text}`), left ? "Hat die Person bessere Texte im ganzen Projekt oder einen Neuaufbau verlangt, nimm dir jetzt die nächsten zwanzig davon vor. Fertig bist du erst, wenn hier nur noch steht, was so richtig ist. Wollte sie weniger, lass die übrigen, wie sie sind."
    : "Hat die Person bessere Texte oder einen Neuaufbau verlangt, gehört das alles dazu, und du bist erst fertig, wenn hier nur noch steht, was so richtig ist. Sonst lass die Texte, wie sie sind."].join("\n"), "hint")].join("\n");

/** Which hints speak for a part of the standard. */
const SPEAKS_FOR = { titles: ["title-identifier"], prose: ["half-sentences"], grouping: ["fragmentation"], placement: ["no-folder"], "task-format": ["no-text"] };
/** Without the hints that would hold against somebody what the person's own rules ask for. */
export function stillMeant(hints, replaced) {
  const silent = new Set(replaced.flatMap((key) => SPEAKS_FOR[key] ?? []));
  return hints.filter(({ rule }) => !silent.has(rule));
}

const NEXT = {
  proposal: "Geändert ist noch nichts. Trifft etwas davon zu, lege den Vorschlag verbessert noch einmal vor, er ersetzt diesen.",
  preview: "Noch ist nichts gespeichert. Geh die Punkte einzeln durch und bessere nach, außer die Person wollte es ausdrücklich so.",
  stored: "War es so gewünscht, übergehe den Hinweis, ohne ihn zu erwähnen. Was du selbst gerade formuliert hast oder was zu deinem Auftrag gehört, verbessere gleich. Alles andere änderst du nur mit Zustimmung.",
};
/** `proposal`: what was handed to the person to decide about, as a preview of what would be. */
export const hintText = (hints, { preview = false, proposal = false } = {}) => [`Hinweise von Astwerk ${proposal ? "zu diesem Vorschlag" : preview ? "zu dieser Vorschau" : "zu dem, was du gerade gespeichert hast"} (automatisch geprüft, keine Fehlermeldung):`,
  signed([...hints.map(({ text }) => `- ${text}`), NEXT[proposal ? "proposal" : preview ? "preview" : "stored"]].join("\n"), "hint")].join("\n");
