// What Astwerk can see for itself after an AI application wrote: deviations
// from the working standard that need no judgement. They are only reported;
// what to do about them is for the person to decide.
const IDENTIFIER = [
  /^\s*\[?[A-Z]{1,3}\d{1,4}(?:[-./_][A-Z]{0,3}\d{1,4})*\]?\s*[:\-–—|/)]\s+/u,
  /\b(?:decision|entscheidung|open question|offene frage|question|frage|task|aufgabe|item|ticket|phase|step|schritt|epic|story)\s*#?[A-Z]?\d{1,4}\b/iu,
  /^\s*[[(]?P[0-4][\])]?\s*[:\-–—|]?\s+/u,
  // T-101 and PROJ-42 are tickets; ISO-9001 and GPT-5 are what the thing is called.
  /^\s*\[?(?!(?:ISO|DIN|EN|IEC|RFC|CVE|GPT|SHA|TLS|USB|EU)-)[A-Z]{1,6}-\d{2,5}\b/u,
];
export const hasIdentifier = (title = "") => IDENTIFIER.some((pattern) => pattern.test(title));
const sizeOf = ({ body }) => (body ?? "").trim().length;

/** `created` entries and `updated` pairs of { before, after } of one call → [{ rule, id, text }]. */
export function checkChanges({ created, updated }) {
  const found = [], after = updated.map((change) => change.after), add = (rule, { id }, text) => found.push({ rule, id, text });
  for (const entry of [...created, ...after]) if (hasIdentifier(entry.title)) add("title-identifier", entry, `#${entry.id} „${entry.title}“: Der Titel enthält eine künstliche Kennung (Priorität, Nummer, Phase). Titel sollen ohne interne Kennungen verständlich sein; Kennungen gehören in den Text.`);
  for (const entry of created) {
    const { id, kind, parent, title } = entry;
    if (kind === "task" && parent !== null) add("task-in-tree", entry, `#${id} ist eine Aufgabe unter einem Thema des Wissensbaums. Aufgaben gehören standardmäßig nur in die To-do-Liste (parent=null), außer es war so gewünscht.`);
    if (kind === "question" || kind === "decision") add("tree-question-decision", entry, `#${id} ist ein eigener Knoten für eine ${kind === "question" ? "offene Frage" : "Entscheidung"}. Im Standard-Wissensbaum gehören Fragen und Entscheidungen in den Text der passenden Notiz, außer sie waren ausdrücklich als eigene Knoten gewünscht.`);
    if (kind === "topic" && ![...created, ...after].some((other) => other.parent === id)) add("empty-topic", entry, `Thema #${id} „${title}“ hat in diesem Aufruf keinen Inhalt bekommen. Leere Gliederungsthemen vermeiden.`);
  }
  const thin = created.filter((entry) => !["topic", "task"].includes(entry.kind) && !entry.file && sizeOf(entry) < 40);
  if (thin.length >= 3) add("fragmentation", thin[0], `${thin.length} Einträge ohne nennenswerten Text (${thin.map(({ id }) => `#${id}`).join(", ")}). Zusammengehöriges lieber in einer zusammenhängenden Notiz erklären.`);
  for (const { before, after: entry } of updated) {
    const [was, is] = [before, entry].map(sizeOf);
    if (was >= 80 && is < was * 0.6) add("text-loss", entry, `Der Text von #${entry.id} ist von ${was} auf ${is} Zeichen geschrumpft. update_item ersetzt den Text: prüfen, ob nichts verloren ging, das nicht entfernt werden sollte.`);
  }
  return found;
}
export const hintText = (hints) => ["Hinweise von Astwerk zum Arbeitsstandard (automatische Prüfung des gespeicherten Ergebnisses):", ...hints.map(({ text }) => `- ${text}`),
  "Nicht eigenmächtig korrigieren: der Nutzerin bzw. dem Nutzer nennen und nur mit Zustimmung ändern."].join("\n");
