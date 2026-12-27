// What follows from the entries of a project by fixed rules: how far it is,
// what waits for what, and what could come next. No model is asked.
import { isTopic, t, tn } from "../core.js";

const DAY = 86_400_000;
const isDone = ({ status }) => status === "done", holds = ({ certainty }) => certainty !== "outdated";
const newest = (a, b) => b.updated.localeCompare(a.updated) || b.id - a.id, oldest = (a, b) => -newest(a, b);

/** Tasks, decisions and questions by their state, without what is outdated. */
export function progress(items) {
  const figures = (kind) => {
    const list = items.filter((entry) => entry.kind === kind && holds(entry)), count = (state) => list.filter(({ status }) => status === state).length, done = count("done"), active = count("active");
    return { total: list.length, done, active, open: list.length - done - active };
  };
  return { tasks: figures("task"), decisions: figures("decision"), questions: figures("question"), entries: items.filter((entry) => !isTopic(entry)).length };
}
/** The open tasks, each in one group: `waiting` for open entries (a link from there says "blocks"), `active`, or simply `open`. */
export function openWork(items, links = []) {
  const open = new Map(items.filter((entry) => holds(entry) && !isDone(entry)).map((entry) => [entry.id, entry])), tasks = items.filter((entry) => entry.kind === "task" && !isDone(entry)).sort(newest);
  const blockers = Map.groupBy(links.filter(({ relation, from }) => relation === "blocks" && open.has(from)), ({ to }) => to), group = (name) => groups.get(name) ?? [];
  const groups = Map.groupBy(tasks, ({ id, status }) => (blockers.has(id) ? "waiting" : status === "active" ? "active" : "open"));
  return { waiting: group("waiting").map((task) => ({ task, waitsFor: blockers.get(task.id).map(({ from }) => open.get(from)) })), active: group("active"), open: group("open"), total: tasks.length };
}
/** What waits for a person: what an AI changed, and what is undecided or unanswered, the oldest first. */
export function attention(items) {
  const pending = (kind) => items.filter((entry) => entry.kind === kind && !isDone(entry) && holds(entry)).sort(oldest);
  return { review: items.filter(({ review }) => review).sort(newest), decisions: pending("decision"), questions: pending("question") };
}

/** What could come next, the most useful first, each with its reason; `act` and `data` are what its button does. `vision` and `rules` are the texts, or null while nobody knows them. */
export function nextSteps({ items, links = [], vision = null, rules = null, now = Date.now() }, limit = 5) {
  const { review, decisions: [decision, ...decisions], questions: [question, ...questions] } = attention(items), { waiting, active, total } = openWork(items, links), steps = [];
  const step = (key, title, why, act, data = {}) => steps.push({ key, title, why, act, data }), about = (key, { id }, title, why) => step(key, title, why, "open", { id });
  // What most tasks wait for sets the most work free.
  const [[blocker, held] = []] = [...Map.groupBy(waiting.flatMap(({ waitsFor }) => waitsFor), (entry) => entry)].sort(([a, one], [b, other]) => other.length - one.length || a.id - b.id), [idle] = active.filter(({ updated }) => now - Date.parse(updated) > 14 * DAY).sort(oldest);
  const loose = items.filter(({ parent, kind }) => parent === null && kind !== "topic" && kind !== "task").length;
  if (vision?.trim() === "") step("vision", t("Describe what the project should become"), t("The project has no vision yet. It sets the direction for people and AI apps."), "cc-edit", { doc: "vision" });
  if (review.length) step("review", tn(review.length, "Review one change from AI apps", "Review {n} changes from AI apps"), t("These entries were created or changed by an AI app and have not been looked at yet."), "cc-section", { section: "work" });
  if (blocker) about("unblock", blocker, t("Finish “{title}”", blocker), tn(held.length, "One task is waiting for it.", "{n} tasks are waiting for it."));
  if (decision) about("decide", decision, t("Make a decision: “{title}”", decision), tn(decisions.length + 1, "The only open decision in the project.", "The oldest of {n} open decisions."));
  if (rules?.trim() === "") step("rules", t("Set working rules"), t("Rules for standards, review and approvals then apply to everyone working on this project."), "cc-section", { section: "rules" });
  if (idle) about("stale", idle, t("Is “{title}” still in progress?", idle), t("Unchanged for {days} days.", { days: Math.floor((now - Date.parse(idle.updated)) / DAY) }));
  if (question) about("question", question, t("Resolve question: “{title}”", question), tn(questions.length + 1, "The only open question.", "The oldest of {n} open questions."));
  if (loose >= 4) step("loose", t("Assign {count} entries to a topic", { count: loose }), t("They sit at project level without a topic."), "view", { view: "tree" });
  if (!total && items.some(({ kind }) => kind === "task")) step("done", t("Set the next goals"), t("All tasks are done."), "todo-add");
  // Rules belong to the beginning, before there is a vision; a question that holds up a task is already named.
  return steps.slice(0, limit).filter(({ key, data }) => !(key === "rules" && vision?.trim()) && !(key === "question" && data.id === blocker?.id));
}

/** The goals of a vision that can be ticked off, and how many are. */
export function criteria(text) {
  const marks = Array.from(text.matchAll(/^\s*[-*] \[([xX ])\] /gm), ([, mark]) => mark);
  return { met: marks.filter((mark) => mark !== " ").length, total: marks.length };
}
export function readingTime(text) {
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
  return { words, minutes: Math.max(1, Math.round(words / 200)) };
}
/** What a long text begins with: its first paragraph, else its first section, else whatever comes first. */
export function opening(text) {
  const blocks = text.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  return blocks.find((block) => !/^(#|\||[-*+] |\d+[.)] |>|```)/.test(block)) ?? /^ {0,3}##\s+(.+?)\s*#*\s*$/m.exec(text)?.[1] ?? blocks[0] ?? "";
}
