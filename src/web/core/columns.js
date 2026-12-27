// Folders side by side, each column the content of the row chosen before it:
// the library on the whiteboard and the archive of the journal.
import { html } from "./dom.js";
import { icon } from "./icons.js";
import { hueOf } from "./model.js";

/** A row that opens the next column. A number as `id` is a topic; anything else shows `sign`, an icon's name or markup. */
export function folderRow({ id, name, count, sign, active }) {
  const topic = typeof id === "number";
  return html`<button class="lib-folder" data-key="${id}" data-folder-id="${id}" ${topic && html`data-target="${id}" style="--folder-hue:${hueOf(id)}"`} aria-expanded="${active}" title="${name}">
    ${topic ? html`<i class="folder-shape"></i>` : typeof sign === "string" ? icon(sign, 18) : sign}<span>${name}</span><small>${count}</small>${icon("chevron", 13)}</button>`;
}
export const column = (key, name, content) => html`<section class="lib-column" data-scroll-column data-col="${key}" aria-label="${name}"><h3 title="${name}">${name}</h3><div class="board-scroll">${content}</div></section>`;
/** The row an arrow key, Home or End leads to. */
export const rowFor = (key, rows, at) => ({ Home: rows[0], End: rows.at(-1), ArrowDown: rows[at + 1], ArrowUp: rows[at - 1] })[key];
