// The example project for trying things out. Its name, its origin and its texts
// say that nothing in it is real. Some of it stands for the work of a connected
// AI application and still waits for a person to look at it.
import { addItem, items, link } from "./items.mjs";
import { createProject } from "./projects.mjs";

export function createExample(db, lang = "de") {
  const say = (german, english) => (lang === "de" ? german : english), person = say("Beispieldaten", "Sample data"), ai = say("Beispiel-KI (MCP)", "Sample AI (MCP)");
  const project = createProject(db, say("Beispiel: Fahrradstraße Lindenweg (Beispieldaten)", "Example: Lindenweg cycle street (sample data)"), { template: true, actor: person, lang });
  const [goals, research, decisions, work, questions] = items(db, project.id).map(({ id }) => id);
  const add = (kind, parent, title, { body = "", origin = person, ...fields } = {}) => addItem(db, project.id, { kind, parent, title, body, origin, ...fields }, { actor: origin, review: origin === ai }).id;

  const goal = add("note", goals, say("Sicherer Schulweg über den Lindenweg", "A safe way to school along Lindenweg"), { body: say(
    "Ziel: Kinder sollen den Lindenweg ohne Begleitung mit dem Rad nutzen können.\n\n*Beispieltext – keine echten Projektdaten.*",
    "Goal: children should be able to cycle along Lindenweg without an adult.\n\n*Sample text – no real project data.*") });
  add("note", goals, say("Gesprächsnotiz Elternbeirat", "Meeting note: parents’ council"), { body: say(
    "## Wünsche\n- Querung an der Schule sichern\n- Keine Elterntaxis vor dem Tor\n\n*Beispieltext.*",
    "## Wishes\n- Make the crossing at the school safe\n- No parents’ drop-off cars at the gate\n\n*Sample text.*") });
  const count = add("source", research, say("Verkehrszählung März (fiktiv)", "Traffic count in March (fictional)"), { url: "https://example.org/verkehrszaehlung",
    body: say("Fiktive Zählung: 1.840 Kfz/Tag, davon ca. 60 % Durchgangsverkehr.", "Fictional count: 1,840 motor vehicles a day, about 60% of them through traffic.") });
  const article = add("source", research, say("Zeitungsartikel: Anwohner fordern Tempo 30 (fiktiv)", "News article: residents call for a 30 km/h limit (fictional)"), { url: "https://example.org/artikel" });
  const finding = add("finding", research, say("Durchgangsverkehr ist das Hauptproblem", "Through traffic is the main problem"), { links: [{ from: count, relation: "supports" }],
    body: say("Aus der Zählung abgeleitet: Ohne Sperrung für den Durchgangsverkehr bleibt die Belastung hoch.", "Derived from the count: unless through traffic is blocked, the load stays high.") });
  const concept = add("document", research, say("Konzeptpapier Modalfilter (Beispiel, KI-generiert)", "Concept paper: modal filter (example, AI-generated)"), { origin: ai, body: say(
    `# Konzept Modalfilter\n\n*Beispieldokument, wie es eine verbundene KI ablegen würde.*\n\n## Ausgangslage\nHoher Durchgangsverkehr laut Zählung [#${count}].\n\n## Vorschlag\n- Poller an der Einmündung Kastanienallee\n- Ausnahme für Rettungsdienste\n\n## Offene Punkte\n- Lieferverkehr\n- Kosten`,
    `# Modal filter concept\n\n*Sample document, as a connected AI would file it.*\n\n## Starting point\nHeavy through traffic according to the count [#${count}].\n\n## Proposal\n- Bollards at the Kastanienallee junction\n- Exemption for emergency services\n\n## Open points\n- Delivery traffic\n- Cost`) });
  const decision = add("decision", decisions, say("Modalfilter an der Einmündung Kastanienallee", "Modal filter at the Kastanienallee junction"), { status: "done", links: [{ from: finding, relation: "supports" }, { from: concept, relation: "supports" }],
    body: say("Begründung: kostengünstig, sofort wirksam, reversibel.", "Reason: inexpensive, effective immediately, reversible.") });
  add("decision", decisions, say("Einbahnstraßenlösung", "One-way street solution"), { links: [{ to: decision, relation: "contradicts" }], body: say("Alternative, noch nicht abschließend bewertet.", "Alternative, not yet fully assessed.") });
  const question = add("question", questions, say("Brauchen Lieferdienste eine Ausnahme?", "Do delivery services need an exemption?"), { links: [{ to: decision, relation: "relates" }] });
  add("question", questions, say("Wer trägt die Kosten der Poller?", "Who pays for the bollards?"), { origin: ai, links: [{ from: concept, relation: "relates" }] });
  const meeting = add("task", work, say("Anwohnerversammlung organisieren", "Organise a residents’ meeting"), { status: "active", links: [{ to: question, relation: "relates" }] });
  const signs = add("task", work, say("Beschilderungsplan erstellen", "Draw up a signage plan"), { links: [{ from: question, relation: "blocks" }, { from: decision, relation: "relates" }] });
  add("task", work, say("Antrag beim Ordnungsamt stellen", "File the application with the public order office"), { links: [{ from: signs, relation: "blocks" }] });
  add("task", work, say("Fotos der Kreuzung sammeln", "Collect photos of the junction"), { status: "done", links: [{ to: article, relation: "relates" }] });
  link(db, goal, decision, "relates", { actor: person });
  link(db, meeting, signs, "relates", { actor: person, log: false });
  return project;
}
