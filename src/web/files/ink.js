// The text layer stays selectable even over highlights. A click without
// a selection edits the mark underneath, a drag always selects fresh text.
import { t, guard, icon, draw } from "../core.js";
import { findQuote, MAX_QUOTE, searchable } from "../../shared/quote.js";

const palette = () => [
  ["gold", t("Yellow")], ["mint", t("Mint")], ["sky", t("Blue")], ["rose", t("Rose")],
];

export function colorChoices(container, color, editing) {
  const options = palette();
  if (editing) options.push(["none", t("Hide highlight and keep note")]);
  for (const [value, name] of options) {
    const label = container.appendChild(document.createElement("label"));
    label.className = "vw-swatch";
    label.title = name;
    label.dataset.ink = value;
    const radio = label.appendChild(document.createElement("input"));
    Object.assign(radio, { type: "radio", name: "ps-color", value, checked: value === color });
    radio.setAttribute("aria-label", name);
    label.append(document.createElement("span"));
  }
}

function offset(box, node, at) {
  const run = (node.nodeType === 3 ? node.parentElement : node).closest?.("[data-at]");
  if (run?.parentElement !== box) return null;
  return Number(run.dataset.at) + (node.nodeType === 3 ? at : at ? run.textContent.length : 0);
}

export function marker(body, { pageText, save, edit }) {
  let menu, timer, drag, hint;
  function dismiss() {
    clearTimeout(timer);
    menu?.remove();
    menu = null;
  }
  function stop() {
    drag?.preview.remove();
    drag = null;
    hint?.remove();
    hint = null;
    body.classList.remove("vw-drawing");
  }
  const escape = () => {
    if (!hint && !menu) return false;
    dismiss();
    stop();
    getSelection().removeAllRanges();
    body.focus({ preventScroll: true });
    return true;
  };

  function show(page, bounds, part) {
    dismiss();
    const bar = document.createElement("div");
    menu = bar;
    bar.className = "vw-palette";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", t("Highlight selection"));
    for (const [value, name] of palette()) {
      const button = bar.appendChild(document.createElement("button"));
      button.type = "button";
      button.className = "vw-swatch";
      button.dataset.ink = value;
      button.title = t("Highlight in {color}", { color: name });
      button.setAttribute("aria-label", button.title);
      button.append(document.createElement("span"));
    }
    const comment = bar.appendChild(document.createElement("button"));
    comment.type = "button";
    comment.className = "vw-quote";
    draw(comment, icon("note", 15));
    comment.append(t("Comment"));
    comment.setAttribute("aria-label", t("Comment"));
    bar.onpointerdown = e => e.preventDefault();
    bar.onclick = guard(async e => {
      const button = e.target.closest("button");
      if (!button || bar.inert) return;
      bar.inert = true;
      try {
        await save(part, button.dataset.ink);
        dismiss();
        getSelection().removeAllRanges();
      } finally { bar.inert = false; }
    });
    page.append(bar);
    const sheet = page.getBoundingClientRect(), view = body.getBoundingClientRect();
    const low = Math.min(sheet.bottom, view.bottom) - bar.offsetHeight - 4;
    const high = Math.max(sheet.top, view.top) + 4;
    const left = Math.max(sheet.left, view.left) + 3;
    const right = Math.min(sheet.right, view.right) - bar.offsetWidth - 3;
    const center = bounds.left + (bounds.width - bar.offsetWidth) / 2;
    const y = bounds.bottom + 7 <= low ? bounds.bottom + 7 : bounds.top - bar.offsetHeight - 7;
    bar.style.left = `${Math.max(left, Math.min(center, right)) - sheet.left}px`;
    bar.style.top = `${Math.max(high, Math.min(y, low)) - sheet.top}px`;
  }

  function selection() {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed || hint) return dismiss();
    const range = sel.getRangeAt(0);
    const startNode = range.startContainer;
    const box = (startNode instanceof Element ? startNode : startNode.parentElement)?.closest(".vw-text");
    if (!box || !body.contains(box)) return dismiss();
    const page = box.parentElement, n = Number(page.dataset.page), text = pageText(n);
    if (!text) return dismiss();
    const start = offset(box, startNode, range.startOffset) ?? 0;
    const end = offset(box, range.endContainer, range.endOffset) ?? text.length;
    const quote = searchable(text.slice(start, end)).slice(0, MAX_QUOTE);
    if (!quote) return dismiss();
    const first = findQuote(text, quote);
    const at = first && first[0] < start ? start + (findQuote(text.slice(start), quote)?.[0] ?? 0) : 0;
    const edge = Math.min(page.getBoundingClientRect().bottom, body.getBoundingClientRect().bottom);
    const rect = [...range.getClientRects()].findLast(r => r.width && r.top < edge);
    if (rect) show(page, rect, { page: n, quote, at });
  }
  // Also catch touch selection handles, which move after pointerup.
  const listening = new AbortController();
  const schedule = () => {
    if (!body.isConnected) return listening.abort();
    clearTimeout(timer);
    timer = setTimeout(selection, 160);
  };
  document.addEventListener("selectionchange", schedule, { signal: listening.signal });
  body.addEventListener("keyup", e => { if (!e.target.closest(".vw-palette")) schedule(); });
  body.addEventListener("click", guard(e => {
    const page = e.target.closest(".vw-page");
    if (!page || hint || e.target.closest("button") || !getSelection().isCollapsed) return;
    const hit = [...page.querySelectorAll(".vw-note-mark")].findLast(mark => {
      const r = mark.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    if (hit) return edit(Number(hit.dataset.entry));
  }));

  // A rectangle also works on pictures and scans with no selectable text.
  function area() {
    dismiss();
    stop();
    getSelection().removeAllRanges();
    body.classList.add("vw-drawing");
    body.focus({ preventScroll: true });
    hint = document.createElement("button");
    hint.className = "vw-area-hint btn small";
    hint.type = "button";
    hint.textContent = t("Drag over a region · Cancel");
    hint.onclick = stop;
    body.closest(".viewer").append(hint);
  }
  body.addEventListener("pointerdown", e => {
    const page = e.target.closest(".vw-page");
    if (!hint || !page || drag || e.button !== 0) return;
    e.preventDefault();
    const preview = page.appendChild(document.createElement("span"));
    preview.className = "vw-area-preview";
    page.setPointerCapture(e.pointerId);
    drag = { page, preview, id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  const move = e => {
    if (!drag || drag.id !== e.pointerId) return;
    const { page, x, y, preview } = drag, box = page.getBoundingClientRect();
    const unit = n => Math.round(Math.min(1, Math.max(0, n)) * 10000);
    const x0 = unit((Math.min(x, e.clientX) - box.left) / box.width);
    const y0 = unit((Math.min(y, e.clientY) - box.top) / box.height);
    const w = unit((Math.max(x, e.clientX) - box.left) / box.width) - x0;
    const h = unit((Math.max(y, e.clientY) - box.top) / box.height) - y0;
    drag.rect = [x0, y0, w, h];
    Object.assign(preview.style, { left: `${x0 / 100}%`, top: `${y0 / 100}%`, width: `${w / 100}%`, height: `${h / 100}%` });
  };
  body.addEventListener("pointermove", move);
  body.addEventListener("pointercancel", stop);
  body.addEventListener("pointerup", guard(async e => {
    if (!drag || drag.id !== e.pointerId) return;
    move(e);
    const { page, rect, preview } = drag;
    const bounds = preview.getBoundingClientRect();
    if (bounds.width < 5 || bounds.height < 5) { preview.remove(); drag = null; return; }
    try { await save({ page: Number(page.dataset.page), rect }); }
    finally { stop(); }
  }));
  return { area, escape };
}
