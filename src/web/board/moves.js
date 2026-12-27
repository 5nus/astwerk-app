// Dragging a title changes the structure, and only once it is dropped: into
// another topic, or before or after one of its siblings. The menu has the same.
import { $, S, api, guard, isTopic, item, kids, placeSibling, reload, t, toast, trail } from "../core.js";
import { board, showInTree } from "./board.js";

/** This close to the edge the canvas moves along, by so many pixels a frame. */
const EDGE = 42, PACE = 8;

export function bindMoves(stage) {
  let source = null, aim = null, frame = 0;
  const clear = () => { cancelAnimationFrame(frame); aim?.el.removeAttribute("data-drop"); aim = null; };
  const finish = () => { clear(); stage.classList.remove("moving"); source = null; };
  /** What letting go here means: { parent }, or { sibling, after }. */
  function wish({ target, clientY }) {
    const el = target.closest(".mleaf, .mnode"), entry = item(el?.dataset.id), leaf = !!el?.matches(".mleaf");
    if (!el || entry === source) return null;
    const { top, height } = (leaf ? el : $(".paper-head", el)).getBoundingClientRect(), y = (clientY - top) / height, beside = entry?.parent === source.parent;
    if (beside && leaf && !isTopic(source) && !kids(source.id).length) return { el, sibling: entry.id, after: y > .5 };
    if (beside && !leaf && isTopic(source) && y >= 0 && y <= 1 && Math.abs(y - .5) > .25) return { el, sibling: entry.id, after: y > .5 };
    const parent = Number(leaf ? el.dataset.topic : el.dataset.id) || null;
    return parent !== source.parent && !trail(parent).includes(source) ? { el, parent } : null;
  }
  stage.addEventListener("dragstart", (e) => {
    source = item(e.target.closest('.board-key[draggable="true"]')?.dataset.id) ?? null;
    if (!source) return;
    e.dataTransfer.setData("application/x-astwerk-item", String(source.id));
    e.dataTransfer.effectAllowed = "move";
    stage.classList.add("moving");
  });
  stage.addEventListener("dragend", finish);
  stage.addEventListener("dragleave", (e) => { if (!stage.contains(e.relatedTarget)) clear(); });
  stage.addEventListener("dragover", (e) => {
    if (!source) return;
    e.preventDefault();
    clear();
    const box = stage.getBoundingClientRect(), pull = (at, span) => (at < EDGE ? -PACE : at > span - EDGE ? PACE : 0), dx = pull(e.clientX - box.left, box.width), dy = pull(e.clientY - box.top, box.height);
    if (dx || dy) frame = requestAnimationFrame(function along() { if (!stage.isConnected) return; board.camera.pan(dx, dy); frame = requestAnimationFrame(along); });
    else aim = wish(e);
    e.dataTransfer.dropEffect = aim ? "move" : "none";
    if (aim) aim.el.dataset.drop = !aim.sibling ? "inside" : aim.after ? "after" : "before";
  });
  stage.addEventListener("drop", guard(async (e) => {
    if (!source) return;
    e.preventDefault();
    const { id, title, parent: from } = source, to = aim, project = S.data.project.id;
    finish();
    if (!to) return;
    if (to.sibling) return placeSibling(id, to.sibling, to.after);
    const move = async (parent, previous) => {
      await api("PATCH", `/api/items/${id}`, { parent, previous: { parent: previous } });
      if (S.data?.project.id !== project) return;
      await reload();
      if (S.view === "tree" && item(id)) await showInTree(id);
    };
    await move(to.parent, from);
    toast(t("Moved “{title}”", { title }), "", { label: t("Undo"), run: guard(() => move(from, to.parent)) });
  }));
}
