// What the views and chat apps read of a project as a whole.
import { missing } from "./errors.mjs";
import { descendants, items as itemsOf, links as linksOf } from "./items.mjs";
import { project as projectOf } from "./projects.mjs";
import { logLines } from "./timeline.mjs";
import { liveTodos } from "./todos.mjs";
import { readyTasks } from "./work.mjs";
import { KIND_LABEL, RELATION_LABEL, byPosition, statusLabel } from "../shared/vocabulary.mjs";

/** Everything the views need, in one read. A caller that already has the entries of revision `itemsAt` gets null instead of them. */
export function board(db, id, { itemsAt } = {}) {
  return db.read(() => {
    const project = projectOf(db, id);
    return { project, items: itemsAt === project.rev ? null : itemsOf(db, project.id), links: linksOf(db, project.id), activity: logLines(db, project.id), todos: liveTodos(db, project.id),
      ...(project.id === db.welcome?.project && { annotations: JSON.parse(db.welcome.annotations) }) };
  });
}

const current = (entry) => entry.certainty !== "outdated";
const ref = (entry) => `[#${entry.id}] ${entry.title}${current(entry) ? "" : " (überholt)"}`;
/** The first line that is no heading. */
function firstLine({ body }) {
  const line = body.split("\n").filter((each) => !/^\s*#/.test(each)).map((each) => each.replace(/^\s*([-*>]|\d+\.)\s+/, "").trim()).find(Boolean);
  return line ? ` — ${line.length > 160 ? `${line.slice(0, 160)}…` : line}` : "";
}

/** The working state as Markdown for chat apps; with a focus only that branch and what is linked to it. */
export function briefing(db, id, focusId = null, { history = true } = {}) {
  const { project, items, links, activity } = board(db, id);
  const byId = new Map(items.map((entry) => [entry.id, entry])), below = Map.groupBy(items.toSorted(byPosition), (entry) => entry.parent);
  const focus = focusId ? byId.get(Number(focusId)) : null;
  if (focusId && !focus) throw missing("Fokus-Eintrag nicht gefunden");
  let scope = items;
  if (focus) {
    const inside = new Set([focus.id, ...descendants(db, focus.id)]);
    for (const { from, to } of links) if (inside.has(from)) inside.add(to); else if (inside.has(to)) inside.add(from);
    scope = items.filter((entry) => inside.has(entry.id));
  }
  const scoped = new Set(scope.map((entry) => entry.id)), of = (kind) => scope.filter((entry) => entry.kind === kind);
  const blockers = Map.groupBy(links.filter(({ relation, from }) => relation === "blocks" && current(byId.get(from)) && byId.get(from).status !== "done"), (link) => link.to);
  const open = of("task").filter((task) => task.status !== "done"), openIds = new Set(open.map((task) => task.id)), tasks = of("task").length;
  const blocked = open.filter((task) => blockers.has(task.id)), questions = of("question").filter((question) => question.status !== "done");
  const above = (entry) => { const titles = []; for (let up = byId.get(entry.parent); up; up = byId.get(up.parent)) titles.push(up.title); return titles.reverse().join(" › "); };

  const out = [`# ${project.name}: Arbeitsstand`, "",
    `Stand ${new Date().toLocaleString("de-DE")} · ${scope.length} Einträge · Aufgaben ${tasks - open.length}/${tasks} erledigt · ${blocked.length} blockiert · ${questions.length} offene Fragen`, ""];
  if (focus) out.push(`## Fokus: ${ref(focus)}`, `Art: ${KIND_LABEL[focus.kind]}${focus.status ? `, ${statusLabel(focus)}` : ""}${focus.parent && byId.has(focus.parent) ? ` · liegt in: ${above(focus)}` : ""}`, "", focus.body || "(kein Text)", "");
  const section = (title, list, line = (entry) => `- ${ref(entry)}${firstLine(entry)}`) => {
    if (!list.length) return;
    out.push(`## ${title}`);
    for (const entry of list) out.push(line(entry));
    out.push("");
  };
  section("Entscheidungen", of("decision").filter(current).sort((a, b) => Number(b.status === "done") - Number(a.status === "done")),
    (entry) => `- ${ref(entry)} (${statusLabel(entry)}${entry.certainty === "uncertain" ? ", unsicher" : ""})${firstLine(entry)}`);
  section("Nächste Schritte", readyTasks(db, project.id).filter((task) => openIds.has(task.id)).map((task) => byId.get(task.id)), (task) => `- ${ref(task)}${task.status === "active" ? " (in Arbeit)" : ""}${firstLine(task)}`);
  section("Blockiert", blocked, (task) => `- ${ref(task)} — wartet auf ${blockers.get(task.id).map(({ from }) => ref(byId.get(from))).join(", ")}`);
  section("Offene Fragen", questions);
  section("Erkenntnisse", of("finding").filter(current), (entry) => `- ${ref(entry)}${entry.certainty === "uncertain" ? " (unsicher)" : ""}${firstLine(entry)}`);
  const outdated = [...of("finding"), ...of("decision")].filter((entry) => !current(entry)).length;
  if (outdated) out.push(`${outdated} überholte ${outdated === 1 ? "Erkenntnis oder Entscheidung ist" : "Erkenntnisse und Entscheidungen sind"} nicht aufgeführt.`, "");
  section("Dokumente", of("document"));
  const outline = [], outlined = new Set();
  const pending = [[focus ? focus.parent : null, 0]];
  while (pending.length) {
    const [parent, depth] = pending.pop();
    if (depth) {
      const entry = byId.get(parent);
      if (!scoped.has(parent) || outlined.has(parent)) continue;
      outlined.add(parent);
      const indent = depth <= 64 ? "  ".repeat(depth - 1) : `… (#${entry.parent}) `;
      outline.push(`${indent}- ${ref(entry)} · ${KIND_LABEL[entry.kind]}${entry.status ? `, ${statusLabel(entry)}` : ""}`);
    }
    const children = below.get(parent) ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push([children[i].id, depth + 1]);
  }
  if (focus) for (const entry of scope) if (!outlined.has(entry.id)) outline.push(`- ${ref(entry)} · ${KIND_LABEL[entry.kind]} (verbunden)`);
  section("Struktur", outline, (line) => line);
  section("Verbindungen", links.filter(({ from, to }) => scoped.has(from) && scoped.has(to) && current(byId.get(from)) && current(byId.get(to))), ({ from, to, relation }) => `- [#${from}] ${RELATION_LABEL[relation][0]} [#${to}]`);
  if (history) section("Letzte Änderungen", activity.filter((line) => !focus || scoped.has(line.item)).slice(0, 8), (line) => `- ${line.at.slice(0, 16).replace("T", " ")} ${line.actor}: ${line.summary}`);
  out.push("---", "Verweise wie [#12] bezeichnen Einträge in Astwerk. Ergebnisse mit add_items oder update_item eintragen.");
  return out.join("\n");
}
