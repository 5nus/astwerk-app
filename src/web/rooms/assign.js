// Which topics a task belongs to, chosen for one task, for one topic, or for
// every task that has none yet. What an assignment is says core/tasks.js.
import { $, $$, ACTIONS, S, ask, todoSaver, draw, guard, html, hueOf, icon, item, pathOf, stateLabel, t, tasksOfTopic, tc, tn, toast, topicPaths, topicsOfTask, unassignedTasks } from "../core.js";

const folded = (text) => text.toLocaleLowerCase("de"), idOf = ({ id }) => id, isDone = ({ status }) => status === "done";
/** Asks for some of the rows, which a field narrows down. `operations` gets the numbers of those ticked. */
function choose(title, hint, placeholder, label, rows, confirm, operations) {
  const save = todoSaver();
  const answer = ask(title, html`${hint}<input id="tt-filter" type="search" placeholder="${placeholder}" autocomplete="off" aria-label="${label}"><div class="pick-list tt-list">${rows}</div>`, confirm,
    { save: () => save(operations($$(".tt-list input:checked").map(({ value }) => Number(value)))) });
  $("#tt-filter").oninput = ({ target }) => { for (const row of $$(".tt-list .pick")) row.hidden = !row.dataset.text.includes(folded(target.value.trim())); };
  // Enter while searching must not confirm what has been ticked so far.
  $("#tt-filter").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); } };
  return answer;
}
const row = (id, text, title, detail, more = "", on = false) => html`<label class="pick" ${more} data-text="#${id} ${folded(text)}"><input type="checkbox" value="${id}" ${on && "checked"}><span><b>${title}</b><small>#${id} · ${detail}</small></span></label>`;

/** Gives a task exactly the topics somebody ticks. It stays filed where it is, unless that topic is not among them. */
export function assignDialog(id) {
  const topics = topicPaths(), had = topicsOfTask(id).map(idOf);
  if (!item(id)) return undefined;
  if (!topics.length) return toast(t("Create a topic first."));
  const rows = topics.map(({ id: topic, path }) => row(topic, path, html`${icon("folder", 14)} ${item(topic).title}`, pathOf(item(topic).parent) || S.data.project.name, html`style="--h:${hueOf(topic)}"`, had.includes(topic)));
  return choose(t("Assign topics"), html`<p class="hint">${t("“{title}” will appear in each selected topic as the same task.", item(id))}</p>`, t("Search topics …"), t("Find a topic"), rows, t("Save"), topics => [{ op: "assign_task", id, topics, add_only: false }]);
}
/** Adds tasks that already exist to a topic, open ones first. */
export function pickTasks(id) {
  const had = new Set(tasksOfTopic(id).map(idOf));
  const tasks = S.data.items.filter(entry => entry.kind === "task" && !had.has(entry.id)).sort((a, b) => isDone(a) - isDone(b));
  if (!item(id)) return undefined;
  if (!tasks.length) return toast(t("All tasks already belong to this topic."));
  const rows = tasks.map((task) => row(task.id, task.title, task.title, isDone(task) ? tc("feature", "Completed") : stateLabel("task", "open")));
  return choose(t("Assign tasks to “{title}”", item(id)), "", t("Find an existing task…"), t("Search for a task"), rows, t("Assignments"),
    chosen => chosen.map(task => ({ op: "assign_task", id: task, topics: [id], add_only: true })));
}
Object.assign(ACTIONS, { "task-topics": guard(({ dataset }) => assignDialog(Number(dataset.id))), "topic-tasks-pick": guard(({ dataset }) => pickTasks(Number(dataset.id))) });

/** Fills `box` with the open tasks that have no topic, a topic to choose beside each. Choosing saves at once. */
export function mountUnassigned(box) {
  const tasks = unassignedTasks().filter((task) => !isDone(task)), topics = topicPaths(), selects = () => $$("select", box);
  box.hidden = !tasks.length || !topics.length;
  draw(box, html`${!box.hidden && html`<details ${$("details", box)?.open && "open"}><summary>${tn(tasks.length, "{n} open task without a topic", "{n} open tasks without a topic")}</summary><ul>${tasks.map(({ id, title }) => html`<li><span title="${title}">${title}</span>
    <select data-task="${id}" aria-label="${t("Topic for {name}", { name: title })}"><option value="">${t("Choose topic…")}</option>${topics.map((topic) => html`<option value="${topic.id}">${topic.path}</option>`)}</select></li>`)}</ul></details>`}`);
  const save = todoSaver();
  box.onchange = guard(async ({ target }) => {
    const at = selects().indexOf(target), { value, dataset: { task } } = target;
    if (!value) return;
    target.disabled = true;
    try { await save([{ op: "assign_task", id: Number(task), topics: [Number(value)], add_only: true }]); }
    finally { mountUnassigned(box); (selects()[at] ?? selects().at(-1))?.focus(); }
  });
}
