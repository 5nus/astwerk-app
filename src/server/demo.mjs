// The example project for trying things out. Its name, its origin and its texts
// say that nothing in it is real. Some of it stands for the work of a connected
// AI application and still waits for a person to look at it.
import { addItem, link } from "./items.mjs";
import { createProject } from "./projects.mjs";

export function createExample(db, lang = "de") {
  const say = (german, english) => (lang === "de" ? german : english), person = say("Beispieldaten", "Sample data"), ai = say("Beispiel-KI (MCP)", "Sample AI (MCP)");
  const project = createProject(db, say("Beispiel: Fahrradstraße Lindenweg (Beispieldaten)", "Example: Lindenweg cycle street (sample data)"), { actor: person });
  const add = (kind, parent, title, { body = "", origin = person, ...fields } = {}) => addItem(db, project.id, { kind, parent, title, body, origin, ...fields }, { actor: origin, review: origin === ai }).id;
  const topic = (title, body) => add("topic", null, title, { body });

  const school = topic(say("Schulweg", "Way to school"), say("Hierher gehört, was Kinder und Eltern für einen sicheren Weg zur Schule brauchen.", "What children and parents need for a safe way to school belongs here."));
  const traffic = topic(say("Verkehr heute", "Traffic today"), say("Hierher gehört, wie viele Autos den Lindenweg heute nutzen und wohin sie wollen.", "How many cars use Lindenweg today, and where they are going, belongs here."));
  const closure = topic(say("Sperre für den Durchgangsverkehr", "Closing the street to through traffic"), say("Hierher gehört, wie Autos ferngehalten werden, die den Lindenweg nur als Abkürzung nutzen.", "How to keep out cars that only use Lindenweg as a short cut belongs here."));
  const permits = topic(say("Schilder und Genehmigung", "Signs and permits"), say("Hierher gehört, was die Stadt verlangt, bevor sich auf der Straße etwas ändert.", "What the city asks for before anything changes on the street belongs here."));
  const residents = topic(say("Anwohner", "Residents"), say("Hierher gehört, wie die Menschen im Lindenweg gefragt und informiert werden.", "How the people living in Lindenweg are asked and informed belongs here."));

  const goal = add("note", school, say("Kinder sollen allein zur Schule radeln können", "Children should be able to cycle to school alone"), { body: say(
    "Kinder sollen den Lindenweg ohne Begleitung mit dem Rad nutzen können. Das ist das Ziel des ganzen Vorhabens.\n\n*Beispieltext, keine echten Projektdaten.*",
    "Children should be able to cycle along Lindenweg without an adult. This is what the whole project is for.\n\n*Sample text, no real project data.*") });
  add("note", school, say("Was sich der Elternbeirat wünscht", "What the parents’ council wishes for"), { body: say(
    "Der Elternbeirat wünscht sich eine gesicherte Querung an der Schule. Außerdem sollen vor dem Tor keine Autos mehr halten, um Kinder abzusetzen.\n\n*Beispieltext.*",
    "The parents’ council would like a safe crossing at the school. Cars should also stop dropping children off right at the gate.\n\n*Sample text.*") });
  const count = add("source", traffic, say("Verkehrszählung März (fiktiv)", "Traffic count in March (fictional)"), { url: "https://example.org/verkehrszaehlung",
    body: say("In dieser erfundenen Zählung fuhren 1.840 Autos am Tag durch den Lindenweg. Etwa 60 Prozent davon fuhren nur hindurch.", "In this invented count, 1,840 cars a day used Lindenweg. About 60 percent of them were only passing through.") });
  const article = add("source", traffic, say("Zeitungsartikel: Anwohner fordern Tempo 30 (fiktiv)", "News article: residents call for a 30 km/h limit (fictional)"), { url: "https://example.org/artikel" });
  const passing = add("note", traffic, say("Die meisten Autos fahren nur hindurch", "Most cars are only passing through"), { links: [{ from: count, relation: "supports" }],
    body: say("Das zeigt die Zählung vom März. Solange der Lindenweg als Abkürzung taugt, bleibt dort viel los.", "The count in March shows this. As long as Lindenweg works as a short cut, it will stay busy.") });
  add("task", traffic, say("Fotos der Kreuzung sammeln", "Collect photos of the junction"), { status: "done", links: [{ to: article, relation: "relates" }] });
  const concept = add("document", closure, say("Konzept für eine Sperre mit Pollern (Beispiel, von einer KI geschrieben)", "Concept for closing the street with bollards (example, written by an AI)"), { origin: ai, body: say(
    `# Konzept für eine Sperre mit Pollern\n\n*Beispieldokument, wie es eine verbundene KI ablegen würde.*\n\n## Ausgangslage\nLaut der Zählung [[#${count}]] fahren die meisten Autos nur durch den Lindenweg hindurch.\n\n## Vorschlag\nPoller an der Einmündung Kastanienallee halten diese Autos fern. Der Rettungsdienst bekommt einen Schlüssel.`,
    `# Concept for closing the street with bollards\n\n*Sample document, as a connected AI would file it.*\n\n## Starting point\nAccording to the count [[#${count}]], most cars are only passing through Lindenweg.\n\n## Proposal\nBollards at the Kastanienallee junction keep these cars out. The emergency services get a key.`) });
  const bollards = add("note", closure, say("Poller an der Einmündung Kastanienallee", "Bollards at the Kastanienallee junction"), { links: [{ from: passing, relation: "supports" }, { from: concept, relation: "supports" }],
    body: say("Der Lindenweg wird an der Kastanienallee mit Pollern gesperrt. Das ist so beschlossen, weil es wenig kostet, sofort wirkt und sich wieder zurückbauen lässt.", "Lindenweg will be closed with bollards at Kastanienallee. This was decided because it costs little, works at once and can be undone.") });
  const deliveries = add("task", closure, say("Klären, ob Lieferdienste eine Ausnahme brauchen", "Find out whether delivery services need an exemption"), { links: [{ to: bollards, relation: "relates" }],
    body: say("Lieferwagen kommen nach der Sperre nur noch von einer Seite in den Lindenweg. Es ist offen, ob ihnen das reicht.", "Once the street is closed, delivery vans can only enter Lindenweg from one side. It is open whether that is enough for them.") });
  add("task", closure, say("Klären, wer die Poller bezahlt", "Find out who pays for the bollards"), { origin: ai, links: [{ from: concept, relation: "relates" }],
    body: say("Das Konzept nennt keine Kosten und auch nicht, wer sie trägt.", "The concept names no costs and does not say who bears them.") });
  const signs = add("task", permits, say("Plan für die Schilder zeichnen", "Draw up a plan for the signs"), { links: [{ from: deliveries, relation: "blocks" }, { from: bollards, relation: "relates" }],
    body: say("Der Plan hängt davon ab, ob Lieferdienste eine Ausnahme bekommen.", "The plan depends on whether delivery services get an exemption.") });
  add("task", permits, say("Antrag beim Ordnungsamt stellen", "File the application with the public order office"), { links: [{ from: signs, relation: "blocks" }] });
  const meeting = add("task", residents, say("Anwohnerversammlung organisieren", "Organise a residents’ meeting"), { status: "active", links: [{ to: deliveries, relation: "relates" }] });
  link(db, goal, bollards, "relates", { actor: person });
  link(db, meeting, signs, "relates", { actor: person, log: false });
  return project;
}
