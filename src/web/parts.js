// The parts of the app that load when they are first needed, and the functions
// in them that other parts call. `here` holds the parts that have loaded, for
// what only matters then: here.editor?.render(). Loading a part adds its
// ACTIONS; a part that shows a view or a sheet exports `render`.

const PARTS = {
  board: () => import("./board/board.js"), ink: () => import("./board/ink.js"), rooms: () => import("./rooms/rooms.js"),
  dashboard: () => import("./rooms/dashboard.js"), topic: () => import("./rooms/topic.js"), todos: () => import("./rooms/todos.js"),
  temporary: () => import("./rooms/temporary.js"), scratchpad: () => import("./rooms/scratchpad.js"), inbox: () => import("./rooms/inbox.js"),
  editor: () => import("./entry/editor.js"), beside: () => import("./entry/beside.js"),
  viewer: () => import("./files/viewer.js"), sources: () => import("./files/sources.js"), merge: () => import("./files/merge.js"),
  control: () => import("./control/control.js"), review: () => import("./control/review.js"),
  contents: () => import("./contents/contents.js"), compose: () => import("./contents/compose.js"), learn: () => import("./contents/learn.js"),
  present: () => import("./contents/present.js"), templates: () => import("./contents/templates.js"),
  settings: () => import("./settings/settings.js"),
  search: () => import("./shell/search.js"), commands: () => import("./shell/commands.js"), add: () => import("./shell/add.js"),
  areas: () => import("./shell/areas.js"), clip: () => import("./shell/clip.js"), start: () => import("./shell/start.js"), help: () => import("./shell/help.js"),
};
/** What a part asks for in the middle of drawing: it has to be here with it. */
const WITH = { board: ["rooms"], editor: ["viewer", "sources", "present"] };
export const here = {};
/** The parts among these, and what they draw with, that have not loaded yet. */
export const missing = (names) => names.flatMap((name) => [name, ...(WITH[name] ?? [])]).filter((name) => !here[name]);
export const part = async (name) => (here[name] ??= await PARTS[name]());
/** Loads what is still missing: at once if somebody waits for it, else one after another so that nothing on the page waits. */
export async function everything(now = false) {
  // Firefox aborts outstanding imports before pagehide. A draft can still veto leaving.
  let unload;
  const leaving = () => unload && !unload.defaultPrevented, stop = event => { unload = event; };
  const load = name => part(name).catch(error => {
    if (!leaving()) console.error(`${name}: ${error.message}`);
  });
  if (now) { await Promise.all(Object.keys(PARTS).map(load)); return; }
  addEventListener("beforeunload", stop);
  try {
    for (const name of Object.keys(PARTS)) {
      if (leaving()) break;
      await load(name);
    }
  } finally { removeEventListener("beforeunload", stop); }
}

const later = (name, run) => async (...args) => (here[name] ?? await part(name))[run](...args);
// The board: showInTree(id, zoomOut), newTopic(parent), addEntries(topic) → menu entries, topicMenu(anchor, topic), setInk(project, notes, newId)
export const showInTree = later("board", "showInTree"), newTopic = later("board", "newTopic"), addEntries = later("board", "addEntries"), topicMenu = later("board", "topicMenu"), setInk = later("ink", "setInk");
// Entries: openItem(id, { select, keepPlace }), closeEditor(), pickTopic(title, current, exclude), moveItem(id), itemMenu(anchor, id)
export const openItem = later("editor", "openItem"), closeEditor = later("editor", "closeEditor"), pickTopic = later("editor", "pickTopic"), moveItem = later("editor", "moveItem"), itemMenu = later("editor", "itemMenu");
// To-dos and the temporary area: createTask(title, body, folder), taskChoices(), temporaryFiles(files), addTemporaryDialog(text)
export const createTask = later("todos", "createTask"), taskChoices = later("todos", "taskChoices"), temporaryFiles = later("temporary", "temporaryFiles"), addTemporaryDialog = later("temporary", "addTemporaryDialog");
// hintSimilar(id) says whether it showed a notice; startCompose({ scope, ids, target, form }); addOwnTemplates(select, kind); ownTemplate(value)
export const hintSimilar = later("merge", "hintSimilar"), startCompose = later("compose", "startCompose"), addOwnTemplates = later("templates", "addOwnTemplates");
// Projects: archiveProject(project), unarchiveProject(project), trashProject(project, entries), importProject(file), importFolder(file)
export const archiveProject = later("settings", "archiveProject"), unarchiveProject = later("settings", "unarchiveProject"), trashProject = later("settings", "trashProject"), importProject = later("add", "importProject"), importFolder = later("add", "importFolder");
