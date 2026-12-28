// A second entry beside the open one, to read and write in both. Each sheet
// saves for itself; an entry is only ever in one of them.
import { $, ACTIONS, S, html, isTopic, item, remember, render as redraw, splitView, t, viewerKind } from "../core.js";
import { here, part as load } from "../parts.js";
import { flush, keyOf } from "./drafts.js";
import { closeEditor, openItem } from "./editor.js";
import { descriptionBlock } from "./descriptions.js";
import { fieldsView } from "./fields.js";
import { fileLink, fileText, mountText } from "./file.js";
import { addressField, byline, kindSign, pinTool, read, readTool, sheet, show, stateLine, textFields, titleField, tool, writeTool } from "./pane.js";

let held = null;
const hold = (i) => { held = i ? { id: i.id, key: keyOf(i) } : null; };
/** The entry held here, if it still exists in the open project. */
const entry = () => { const i = held && item(held.id); return i && keyOf(i) === held.key ? i : null; };

const swap = () => t("Swap this entry with the one in the editor");
const pane = sheet("be", $("#beside"), {
  bar: (i) => html`${kindSign(i, 14)}<span class="ed-gap"></span>${stateLine(pane)}${!i.file && [writeTool("be-write"), readTool(pane, i)]}${pinTool(i)}${tool("beside-swap", "columns", swap(), { size: 17 })}${tool("beside-close", "x", t("Close second view"))}`,
  content: (i) => html`<div class="ed-lead" data-key="lead">${byline(i)}</div>${titleField(pane)}${addressField(pane, i)}${fieldsView(i, false)}${descriptionBlock(i)}${i.file && (viewerKind(i) ? here.viewer.viewer(i) : fileLink(i))}${textFields(pane, i)}${i.file && !viewerKind(i) && fileText(i, true)}`,
  mounted: (i) => mountText(pane, i),
  pressed(e) {
    // An enlarged file closes first; the app does that in either sheet.
    if (e.key !== "Escape" || $(".viewer.wide", pane.el)) return false;
    e.preventDefault();
    e.stopPropagation();
    if (e.target.id === "be-body" && read(pane)) return true;
    if (e.target.matches("input, textarea")) e.target.blur(); else ACTIONS["beside-close"]();
    return true;
  },
});

export function render() {
  // Settings and the trash have no entries: the sheet waits there for the project to return.
  if (held && S.data && (!entry() || S.open === held.id)) held = null;
  const i = S.data && splitView.matches ? entry() : null;
  document.body.classList.toggle("has-beside", !!i);
  show(pane, i ?? undefined);
}
splitView.addEventListener("change", () => { flush(); render(); });

Object.assign(ACTIONS, {
  /** Puts an entry into the second sheet; the one in the editor moves there. */
  "open-beside": async ({ dataset: { id } }) => {
    const i = item(id);
    if (!i || isTopic(i)) return;
    await load("viewer");
    hold(i);
    if (S.open === i.id) closeEditor(false); else remember(i.id);
    return redraw();
  },
  "beside-swap": () => { const next = entry(); if (!next) return; hold(S.open === null ? null : item(S.open)); return openItem(next.id); },
  "beside-close": () => { flush(); hold(null); return redraw(); },
});
