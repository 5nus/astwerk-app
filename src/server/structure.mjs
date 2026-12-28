// The outline of a project for an AI application: enough to see where
// something belongs, what hangs together and what stands out, without reading
// a single note. A large project is shown with less detail instead of in pages,
// because half an outline is of no use to anybody who wants to file something.
import { links as linksOf } from "./items.mjs";
import { prefix, quoted } from "./values.mjs";
import { branchOf, isTopic, outlineOf, pathOf, remarksOn, topicOf } from "../shared/structure.mjs";
import { KIND_LABEL, RELATION_LABEL } from "../shared/vocabulary.mjs";

/** As it stands in the database now, inside a preview as it would stand. */
export const outline = (db, project) => outlineOf(db.all(`SELECT id, parent_id AS parent, kind, title, status, position, substr(body, 1, 2000) AS body
  FROM items WHERE project_id = ? AND deleted IS NULL`, project), linksOf(db, project));

const ENOUGH = 20_000;
/** The texts of a project and what joins them, for a look at how they are written. `inside` tells which of them lie at or below the topic `within`. */
export function textsOf(db, project, within) {
  const entries = db.all(`SELECT id, parent_id AS parent, kind, file, file_name AS fileName, substr(body, 1, ${ENOUGH}) AS body FROM items WHERE project_id = ? AND deleted IS NULL ORDER BY id`, project);
  const above = new Map(entries.map(({ id, parent }) => [id, parent])), under = (id) => { for (let at = id; at; at = above.get(at)) if (at === within) return true; return false; };
  return { entries, links: linksOf(db, project), inside: within === undefined ? () => true : ({ id }) => under(id) };
}

const READABLE = 3_000_000;
/** What the entries of a project say except for those `without`, or null if that is too much to read for one answer. */
export function wordsBeside(db, project, without) {
  const where = "FROM items WHERE project_id = ? AND deleted IS NULL";
  if (db.get(`SELECT coalesce(sum(octet_length(body)), 0) AS size ${where}`, project).size > READABLE) return null;
  return db.all(`SELECT id, title, body, url ${where}`, project).filter(({ id }) => !without.has(id)).map(({ title, body, url }) => `${title}\n${body}\n${url ?? ""}`).join("\n");
}

const BUDGET = 24_000, TITLE = 140, PAIRS = 10, NAMED = 6, EACH = 3;
/** How much is shown, from everything to the bare main topics. The first that fits is taken. */
const DETAILS = [{ entries: Infinity, links: true, text: 220 }, { entries: 12, links: true, text: 160 }, { entries: 4, text: 120 }, { entries: 0, text: 120 }, { entries: 0, depth: 3 }, { entries: 0, depth: 2 }, { entries: 0, depth: 1 }];
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`, entriesText = (n) => count(n, "Eintrag", "Einträge"), topicsText = (n) => count(n, "Unterthema", "Unterthemen");
const oneLine = (text, most) => { const line = text.replace(/\s+/g, " ").trim(), short = prefix(line, most); return short.length < line.length ? `${short}…` : line; };
/** What belongs to a topic, in its own first words. */
const aboutText = ({ entry }, most) => { const line = entry.body.split("\n").map((each) => each.replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, "").trim()).find(Boolean); return line ? ` — ${oneLine(line, most)}` : ""; };

function topicLine(node, { text = 0, depth, fresh }) {
  const hidden = node.depth + 1 === depth && node.topics ? topicsText(node.topics) : "", direct = node.children.filter((child) => !isTopic(child)).length;
  const inside = [hidden, entriesText(node.entries), node.topics && direct && `davon ${direct} direkt hier`].filter(Boolean).join(", ");
  return `[${fresh?.has(node.entry.id) ? "neu" : `#${node.entry.id}`}] ${oneLine(node.entry.title, TITLE)} · Thema, ${node.entries || node.topics ? inside : "leer"}${text ? aboutText(node, text) : ""}`;
}
function entryLine(node, outgoing, { nodes }) {
  const { entry } = node, state = [KIND_LABEL[entry.kind], entry.status === "done" && "erledigt"].filter(Boolean).join(", ");
  // Links inside of one topic tell nothing about where something belongs.
  const elsewhere = (outgoing.get(entry.id) ?? []).filter(({ to }) => nodes.has(to) && !isTopic(nodes.get(to)) && topicOf(nodes.get(to)) !== topicOf(node));
  const joined = Array.from(Map.groupBy(elsewhere, ({ relation }) => relation), ([relation, links]) => `${RELATION_LABEL[relation][0]} ${links.map(({ to }) => `#${to}`).join(", ")}`);
  return `[#${entry.id}] ${oneLine(entry.title, TITLE)} · ${[state, ...joined].join(" · ")}`;
}
/** The lines of a branch, or null as soon as they are too many. */
function draw(view, roots, detail, most) {
  const lines = [], shown = [], outgoing = detail.links ? Map.groupBy(view.links, ({ from }) => from) : new Map(), base = roots[0]?.depth ?? 0, waiting = [];
  let size = 0;
  const say = (depth, text) => { lines.push(`${"  ".repeat(Math.min(depth, 20))}- ${text}`); size += lines.at(-1).length + 1; return size <= most; };
  const follow = (list) => { for (const each of list.toReversed()) waiting.push(each); };
  follow(roots.map((node) => ({ node })));
  while (waiting.length) {
    const { node, depth, rest, elsewhere } = waiting.pop();
    if (rest) { if (!say(depth, `… und ${count(rest, "weiterer Eintrag", "weitere Einträge")}`)) return null; continue; }
    const at = depth ?? node.depth - base;
    if (elsewhere) { if (!say(at, `[#${node.entry.id}] ${oneLine(node.entry.title, TITLE)} · Aufgabe${node.entry.status === "done" ? ", erledigt" : ""}, verbunden${topicOf(node) ? `, steht unter #${topicOf(node).entry.id}` : ""}`)) return null; continue; }
    shown.push(node.entry.id);
    if (!say(at, isTopic(node) ? topicLine(node, { ...detail, ...(detail.depth && { depth: detail.depth + base }) }) : entryLine(node, outgoing, view))) return null;
    if (detail.depth && at + 1 >= detail.depth) continue;
    let left = detail.entries;
    const next = [], others = node.children.filter((child) => !isTopic(child)).length + node.assigned.length;
    for (const child of node.children) if (isTopic(child) || left-- > 0) next.push({ node: child });
    for (const task of node.assigned) if (left-- > 0) next.push({ node: task, depth: at + 1, elsewhere: true });
    if (detail.entries && others > detail.entries) next.push({ rest: others - detail.entries, depth: at + 1 });
    follow(next);
  }
  return { lines, shown };
}
/** Which main topics are joined by links, and by how many. */
function crossings({ nodes, links }, inside) {
  const pairs = new Map();
  for (const { from, to } of links) {
    const [a, b] = [nodes.get(from), nodes.get(to)];
    if (!a || !b || (inside && !inside(a) && !inside(b)) || branchOf(a) === branchOf(b) || !isTopic(branchOf(a)) || !isTopic(branchOf(b))) continue;
    const key = [branchOf(a), branchOf(b)].map(({ entry }) => entry.id).sort((one, other) => one - other).join();
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  return [...pairs].sort(([, a], [, b]) => b - a).slice(0, PAIRS).map(([key, n]) => `- ${key.split(",").map((id) => `[#${id}] ${oneLine(nodes.get(Number(id)).entry.title, 60)}`).join(" und ")}: ${count(n, "Verbindung", "Verbindungen")}`);
}

/** The outline as text, with all it shows in `shown`. `within`: only this topic. `check`: with what stands out. */
export function outlineText(view, { name, revision, folders = "", within, check = false, budget = BUDGET }) {
  const root = within === undefined ? null : view.nodes.get(within), roots = root ? [root] : view.top;
  let drawn = null, detail;
  for (detail of DETAILS) if ((drawn = draw(view, roots, detail, budget))) break;
  // More main topics than fit. Nobody can find their way there, and that is worth saying.
  drawn ??= { lines: view.top.slice(0, 200).map((node) => `- ${isTopic(node) ? topicLine(node, detail) : entryLine(node, new Map(), view)}`), shown: view.top.slice(0, 200).map(({ entry }) => entry.id) };
  const all = [...view.nodes.values()], main = view.top.filter(isTopic).length, topics = all.filter(isTopic).length;
  const inside = root && ((node) => node === root || pathOf(node).includes(root)), joined = crossings(view, inside);
  const out = [`# Gliederung von ${quoted(name)}${root ? `: ${[...pathOf(root), root].map(({ entry }) => oneLine(entry.title, 80)).join(" › ")}` : ""}`,
    [`Revision ${revision}`, `${count(main, "Hauptthema", "Hauptthemen")}, ${topicsText(topics - main)}, ${entriesText(all.length - topics)}`, folders && `To-do-Ordner: ${folders}`].filter(Boolean).join(" · "), "", ...drawn.lines];
  if (detail.entries !== Infinity) out.push("", `Das Projekt ist groß. ${detail.entries ? `Gezeigt sind höchstens ${detail.entries} Einträge je Thema.` : `Gezeigt sind nur Themen${detail.depth ? ` bis zur ${detail.depth}. Ebene` : ""}.`} Mehr zeigt dieselbe Ansicht mit within=ID eines Themas.`);
  if (joined.length) out.push("", "## Verbindungen zwischen Hauptthemen", ...joined);
  if (check) {
    const remarks = remarksOn(view).filter(({ nodes }) => !inside || nodes.some((node) => node && inside(node)));
    out.push("", "## Was beim Zählen auffällt", ...(remarks.length ? [...remarkTexts(remarks).map(({ text }) => `- ${text}`), "", "Das sind Hinweise, keine Fehler. Ob sich Themen überschneiden, ob etwas am falschen Platz steht und ob eine ungleiche Verteilung zur Sache passt, zeigt nur der Inhalt."]
      : ["Nichts. Ob sich Themen überschneiden und ob alles am richtigen Platz steht, zeigt nur der Inhalt."]));
  }
  return { text: out.join("\n"), shown: drawn.shown };
}
/** Only the topics, for an application that has just rearranged them. `fresh`: new ones whose numbers are not final yet. */
export function topicsOnly(view, fresh) {
  for (const detail of DETAILS.slice(3)) { const drawn = draw(view, view.top.filter(isTopic), { ...detail, fresh }, BUDGET / 3); if (drawn) return drawn.lines.join("\n"); }
  return "";
}

/** One remark in a sentence somebody can act on. `ids: false` in a preview, where the numbers of new topics are not final. */
export function remarkText({ rule, nodes, n, of, was, small }, { ids = true } = {}) {
  const name = (node) => `${quoted(node.entry.title)}${ids ? ` (#${node.entry.id})` : ""}`, names = nodes.slice(0, NAMED).filter(Boolean).map(name).join(", ") + (nodes.length > NAMED ? ` und ${nodes.length - NAMED} weitere` : "");
  return {
    chain: () => `In diesen Themen steht jeweils nur das nächste: ${nodes.map(name).slice(0, NAMED).join(" › ")}. Wer etwas sucht, klickt sich durch, ohne wählen zu können.`,
    wide: () => `${nodes[0] ? `Unter ${names}` : "Auf der obersten Ebene"} stehen ${n} Einträge nebeneinander. So viele überblickt niemand. Gibt es Gruppen darin, nach denen jemand suchen würde?`,
    loose: () => `Unter ${names} stehen ${count(n, "Eintrag", "Einträge")} neben ${count(of, "Unterthema", "Unterthemen")}. Passen sie in eines davon, vielleicht unter einem weiteren Titel, oder ist hier anders zu teilen? Wer etwas sucht, muss sonst überall nachsehen. Für ein, zwei Einträge lohnt sich kein neues Unterthema.`,
    outside: () => `Zu keinem Thema gehört: ${names}. Auf der obersten Ebene sucht man nur, was das ganze Projekt betrifft, alles andere bei seinem Thema. Fehlt für etwas, das durch mehrere Themen hindurchgeht, ein eigenes?`,
    flat: () => `Auf der obersten Ebene stehen ${n} Themen nebeneinander, ${of} davon ohne Unterthemen${small ? `. Viel kleiner als die übrigen sind ${names}` : `: ${names}`}. Welche davon würde jemand von selbst unter einem Namen zusammenfassen, und welche sind ein Teil von anderen?`,
    small: () => `Auf der obersten Ebene stehen ${n} Themen nebeneinander, und diese sind viel kleiner als die übrigen: ${names}. Gehören welche davon zusammen oder in ein größeres Thema? Eines, nach dem jemand von selbst sucht, darf klein sein.`,
    alike: () => `Zwei Themen heißen fast gleich: ${nodes.map(name).join(" und ")}. Ist dasselbe gemeint, gehören sie zusammen, sonst sollten die Titel den Unterschied sagen.`,
    "by-kind": () => `Nach Art oder Dringlichkeit benannt statt nach der Sache: ${names}. Gesucht wird nach der Sache. Was noch zu klären oder zu tun ist, sagt eine Aufgabe an ihrem Thema, und was dringend ist oder einen Fehler behebt, kann ein To-do-Ordner sagen.`,
    asks: () => `Als Notiz gespeichert, obwohl der Titel eine Frage stellt: ${names}. Ist die Antwort noch offen, ist das eine Aufgabe (kind=task), nämlich etwas zu klären oder zu entscheiden. Steht die Antwort schon im Text, sollte der Titel sie nennen.`,
    "no-text": () => `Ohne Beschreibung: ${names}. Ein Satz dazu, was hierher gehört, hilft beim Ablegen und beim Suchen.`,
    single: () => `${n > 1 ? "Nur ein oder zwei Einträge stehen" : "Nur ein einziger Eintrag steht"} unter ${names}. Lohnt sich dafür ein eigenes Thema?`,
    empty: () => `Hier steht noch nichts: ${names}.`,
    emptied: () => `Hier steht nichts mehr, seit du umgeordnet hast: ${names}. Wird das Thema nicht mehr gebraucht, lege es mit trash in den Papierkorb.`,
    reused: () => `Umbenannt, obwohl das meiste von dort jetzt woanders steht: ${nodes.slice(0, NAMED).map((node, at) => `${quoted(was[at])} heißt jetzt ${name(node)}`).join(", ")}. Was auf das alte Thema verweist, führt damit zu einer anderen Sache. Lege für neue Sachgebiete neue Themen an und das alte in den Papierkorb.`,
    apart: () => `Von den ${of} Einträgen unter ${names} hängen ${n} mit Einträgen in anderen Ästen zusammen. Wahrscheinlich sucht man sie dort.`,
    uneven: () => `Unter ${names} stehen ${n} von ${of} Einträgen, also mehr als die Hälfte.`,
  }[rule]();
}
/** → [{ rule, ids, text }]. Of each kind only the first few: a hundred of them say no more than three. */
export const remarkTexts = (remarks, options) => Array.from(Map.groupBy(remarks, ({ rule }) => rule), ([rule, list]) => [
  ...list.slice(0, EACH).map((remark) => ({ rule, ids: remark.nodes.flatMap((node) => node?.entry.id ?? []), text: remarkText(remark, options) })),
  ...(list.length > EACH ? [{ rule, ids: [], text: `Dasselbe gilt noch an ${count(list.length - EACH, "weiteren Stelle", "weiteren Stellen")}.` }] : []),
]).flat();
