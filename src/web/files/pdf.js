// PDF pages, text and passages all use coordinates relative to the same
// page. Only pages near the viewport need a raster image and selectable text.
import { $, $$, ACTIONS, S, ask, deletionBasis, draw, guard, html, icon, insertItem, item, kids, notice, patchEntry, publicView, safeUrl, saveAndReload, t, tn, toast, topicOptions } from "../core.js";
import { marker, colorChoices } from "./ink.js";
import { locate, passageBody, passagesOf } from "../../shared/quote.js";

const box = ([x, y, w, h]) => `left:${100 * x}%;top:${100 * y}%;width:${100 * w}%;height:${100 * h}%`;
const marks = (rects, name) => rects.map((rect) => html`<span class="${name}" style="${box(rect)}"></span>`);
const measure = document.createElement("canvas").getContext("2d");
measure.font = "100px sans-serif";
function textLayer(runs, ratio) {
  let offset = 0;
  return runs.map(({ text, box: [x, y, w, h], end }) => {
    const size = 100 * h * ratio, width = size * measure.measureText(text).width;
    const at = offset;
    offset += text.length + (end ? 1 : 0);
    return html`<span data-at="${at}" style="left:${x * 100}%;top:${y * 100}%;font-size:${size}cqw;transform:scaleX(${width ? w * 10000 / width : 1})">${text}</span>${end && html`<br>`}`;
  });
}

const original = runs => runs.map(r => r.text + (r.end ? "\n" : "")).join("");
function highlights(page, runs, notes) {
  const text = original(runs), spans = $$(".vw-text span", page), sheet = page.getBoundingClientRect();
  if (!sheet.width) return [];
  return notes.map(part => {
    const { id, color = "mint", rect, quote } = part;
    if (color === "none") return false;
    const mark = coords => html`<span class="vw-note-mark" data-entry="${id}" data-ink="${color}" style="${box(coords)}"></span>`;
    if (rect) return mark(rect.map(n => n / 10000));
    const found = quote && locate(text, part);
    if (!found) return false;
    return spans.map(span => {
      const at = Number(span.dataset.at), node = span.firstChild;
      const start = Math.max(0, found[0] - at), end = Math.min(found[1] - at, node?.length ?? 0);
      if (end <= start) return false;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const r = range.getBoundingClientRect();
      return mark([(r.left - sheet.left) / sheet.width, (r.top - sheet.top) / sheet.height, r.width / sheet.width, r.height / sheet.height]);
    });
  });
}

function bookmarks(entries) {
  return html`<ul>${entries.map(({ title, page, url, children }) => html`<li>${page ? html`<button type="button" data-vw="jump" data-to="${page}">${title}</button>` :
    url && safeUrl(url) ? html`<a href="${safeUrl(url)}" target="_blank" rel="noreferrer">${title}</a>` : title}${children?.length > 0 && bookmarks(children)}</li>`)}</ul>`;
}

export function pdf({ model, entry, tools, tool, body, find, image, get, commands, focus, stepper, current, pageTo }) {
  const panel = find(".vw-panel"), extra = find(".vw-extra"), layers = new Map(), { pages, outline } = model;
  let notes = [], side, turn = 0, timer, hits = [], hit = 0, jump;
  draw(tools, html`${outline.length > 0 && tool("outline", t("Contents"), "outline")}${tool("find", t("Search in document"), "search")}
    <button type="button" class="vw-tool vw-annotations" data-vw="notes" aria-expanded="false">${icon("note", 16)}${t("Annotations")}</button>`);
  draw(body, html`${pages.map(({ number, width, height }) => html`<div class="vw-page" data-page="${number}" style="aspect-ratio:${width}/${height}"></div>`)}`);
  const elements = $$(".vw-page", body);
  function paint(n) {
    const layer = layers.get(n);
    const page = elements[n - 1], underlines = $(".vw-underlines", page);
    if (!underlines) return;
    draw(underlines, html`${highlights(page, layer?.runs ?? [], notes.filter(part => part.page === n))}`);
    if (jump?.page === n) reveal();
  }
  async function load(el) {
    const n = Number(el.dataset.page), { width, height } = pages[n - 1];
    draw(el, html`<img draggable="false" alt="${t("Page {n}", { n })}" src="${image("page=" + n)}"><div class="vw-underlines"></div><div class="vw-marks"></div><div class="vw-text"></div>`);
    const pic = el.firstChild;
    pic.onload = () => el.classList.add("loaded");
    pic.onerror = () => draw(el, notice({ title: t("Preview not available"), tone: "error", retry: true }));
    try {
      const layer = await get(`layer?page=${n}`);
      if (el.firstChild !== pic) return;
      layers.set(n, layer);
      draw($(".vw-text", el), html`${textLayer(layer.runs, height / width)}`);
      paint(n);
    } catch { if (el.firstChild === pic) paint(n); }
  }
  const visible = new Set(), observer = new IntersectionObserver((changes) => {
    for (const { target, isIntersecting } of changes) {
      if (isIntersecting) {
        visible.add(target);
        if (!target.firstChild) load(target);
      } else if (visible.delete(target) && !target.contains(getSelection()?.anchorNode)) {
        layers.delete(Number(target.dataset.page));
        target.classList.remove("loaded");
        draw(target, "");
      }
    }
    if (hits.length) mark(turn);
  }, { root: body, rootMargin: "1100px 0px" });
  elements.forEach((el) => observer.observe(el));
  stepper(t("Page"), pages.length, (n) => {
    jump = null;
    const el = elements[n - 1];
    current(n);
    body.scrollTop = el.offsetTop - elements[0].offsetTop;
  });
  body.onscroll = () => {
    const y = body.scrollTop + body.clientHeight * .4;
    for (const el of visible) if (el.offsetTop <= y && y <= el.offsetTop + el.offsetHeight) { current(Number(el.dataset.page)); break; }
  };
  body.addEventListener("click", (e) => {
    if (e.target.closest("[data-retry]")) load(e.target.closest(".vw-page"));
  });
  const noteBody = part => passageBody({ ...part, label: entry.fileName, sha: entry.file });
  const title = ({ page, quote, comment }) => (comment || quote || t("Page {n}", { n: page })).split("\n")[0].slice(0, 180);
  function editable(part) {
    return part.source.kind === "note" && part.source.body === noteBody(part);
  }
  const deletable = part => editable(part) && !part.source.file && !kids(part.id).length;
  const deletePassage = guard(async (part, draft = null) => {
    if (!part || !ink || !deletable(part)) return;
    const { id, source } = part;
    if (item(id)?.item_revision !== source.item_revision || item(id)?.created !== source.created)
      throw new Error(t("The project has changed in the meantime. Check the current state and confirm again."));
    const basis = deletionBasis(id);
    const confirmed = await ask(t("Delete passage"),
      html`<p>${t("The entry “{title}” will also be deleted. The PDF will stay unchanged.", source)}</p>`, t("Delete"), { danger: true });
    if (!confirmed) return draft && keep(part, "", draft);
    return ACTIONS["item-delete"]({ dataset: { id, ...basis } });
  });
  async function write(part, parent) {
    if (part.source) {
      const { id, item_revision, body, title: previous } = part.source;
      const patch = { body: noteBody(part), expected_revision: item_revision };
      if (title(passagesOf(body)[0]) === previous) patch.title = title(part);
      await saveAndReload(patchEntry(id, patch));
    } else {
      await saveAndReload(insertItem({ title: title(part), kind: "note", parent,
        body: noteBody(part), links: [{ to: entry.id }] }));
    }
    refresh();
  }
  async function keep(part, quickColor, draft = part) {
    if (quickColor) {
      await write({ ...part, color: quickColor }, entry.parent ?? null);
      return toast(t("Annotation saved"));
    }
    const { quote, rect, source, page } = part, marked = quote || rect;
    const pending = ask(source ? t("Edit annotation") : marked ? t("Highlight and comment") : t("Comment on page {n}", { n: page }), html`
      ${quote && html`<blockquote class="vw-quoted">${quote}</blockquote>`}
      ${marked && html`<div class="vw-colors" role="group" aria-label="${t("Highlight color")}"></div>`}
      <label class="field"><span>${t("Comment")}</span><textarea id="ps-comment" autofocus rows="3" ${!marked && "required"}>${draft.comment}</textarea></label>
      ${!source && html`<label class="field"><span>${t("Topic")}</span><select id="ps-parent">${topicOptions(entry.parent ?? null)}</select></label>`}`,
    t("Save"), { save: () => {
      const field = $("#ps-comment"), comment = field.value.trim(), parent = $("#ps-parent")?.value;
      if (!marked && !comment) { field.focus(); return false; }
      const color = $('#dialog input[name="ps-color"]:checked')?.value;
      return write({ ...part, comment, color }, parent === "auto" ? "auto" : Number(parent) || null);
    } });
    const dialog = $("#dialog"), form = $("form", dialog);
    if (source && deletable(part)) {
      $(".actions", dialog).insertAdjacentHTML("afterbegin", html`<button type="button" class="btn danger" data-delete-passage>${icon("trash", 15)}${t("Delete passage")}</button>`);
      $("[data-delete-passage]", dialog).onclick = () => dialog.close("delete");
    }
    if (marked) colorChoices($(".vw-colors", form), draft.color ?? "mint", !!source);
    await pending;
    if (dialog.returnValue === "delete") return deletePassage(part, {
      comment: $("#ps-comment", form).value, color: $('input[name="ps-color"]:checked', form)?.value,
    });
  }
  const edit = id => {
    const part = notes.find(n => n.id === id);
    if (part && editable(part)) return keep(part);
    if (part) return import("../parts.js").then(m => m.openItem(id));
  };
  const ink = !publicView && marker(body, {
    pageText: n => layers.has(n) && original(layers.get(n).runs), save: keep, edit,
  });
  function list() {
    draw(panel, html`<h4>${tn(notes.length, "{n} passage", "{n} passages")}</h4>
      ${ink && html`<div class="vw-passages-bar"><button type="button" class="btn small" data-vw="note-area">${t("Highlight area")}</button>
        <button type="button" class="btn small" data-vw="note-page">${t("Comment on this page")}</button></div>`}
      ${notes.length ? html`<ol class="vw-passages">${notes.map(part => html`<li data-ink="${part.color ?? "mint"}">
        ${ink && editable(part) && html`<button type="button" class="vw-edit-note" data-vw="note-edit" data-note="${part.id}" title="${t("Edit annotation")}" aria-label="${t("Edit annotation")}">${icon("edit", 15)}</button>`}
        ${ink && deletable(part) && html`<button type="button" class="vw-delete-note" data-vw="note-delete" data-note="${part.id}" title="${t("Delete passage")}" aria-label="${t("Delete passage")}">${icon("trash", 15)}</button>`}
        <button class="vw-passage-jump" type="button" data-vw="jump" data-to="${part.page}" data-note="${part.id}">${t("p. {n}", { n: part.page })}${part.quote && html`<q>${part.quote}</q>`} ${part.comment}</button>
        </li>`)}</ol>` : html`<p class="vw-note">${ink ? t("Select text and choose a color or add a comment.") : t("No annotations yet")}</p>`}`);
  }
  function refresh() {
    const next = S.data.items.flatMap(source => source.body?.includes(entry.file) ? passagesOf(source.body)
      .filter(({ sha }) => sha === entry.file).map(part => ({ ...part, id: source.id, source })) : []).sort((a, b) => a.page - b.page);
    if (next.length === notes.length && next.every((note, i) => note.source === notes[i].source)) return;
    notes = next;
    for (const el of visible) paint(Number(el.dataset.page));
    if (side === "notes") list();
  }
  function outer(name) {
    side = name === side ? null : name;
    panel.hidden = !side;
    find('[data-vw="notes"]').setAttribute("aria-expanded", String(side === "notes"));
    if (side === "notes") list();
    if (side === "outline") draw(panel, html`<nav class="vw-outline">${bookmarks(outline)}</nav>`);
  }
  commands.notes = () => outer("notes");
  if (ink) {
    commands["note-edit"] = button => edit(Number(button.dataset.note));
    commands["note-delete"] = button => deletePassage(notes.find(n => n.id === Number(button.dataset.note)));
    commands["note-page"] = () => keep({ page: Number(find(".vw-number").value) || 1 });
    commands["note-area"] = () => { outer(null); ink.area(); };
  }
  commands.outline = () => outer("outline");
  commands.jump = ({ dataset: { to, note } }) => {
    pageTo(Number(to));
    if (!note || !elements[to - 1]) return;
    jump = { page: Number(to), note };
    if (layers.has(jump.page) || $(".vw-note-mark", elements[to - 1])) reveal();
  };
  // A distant page may still be waiting for its text layer.
  function reveal() {
    const { page, note } = jump;
    jump = null;
    const signs = $$(`.vw-note-mark[data-entry="${note}"]`, elements[page - 1]);
    if (!signs.length) return;
    const view = body.getBoundingClientRect(), at = signs[0].getBoundingClientRect();
    if (at.bottom > view.bottom || at.top < view.top) body.scrollTop += at.top - view.top - view.height / 3;
    if (at.right > view.right || at.left < view.left) body.scrollLeft += at.left - view.left - view.width / 3;
    for (const el of signs) {
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 1800);
    }
  }

  function clear() {
    clearTimeout(timer);
    turn++;
    hits = [];
    for (const el of $$(".vw-marks", body)) draw(el, "");
  }
  async function mark(ticket) {
    const targets = hits.filter(({ page }) => visible.has(elements[page - 1]) && $(".vw-marks", elements[page - 1])?.matches(":empty")).map(({ page }) => page);
    const q = find(".vw-find input")?.value;
    for (let k = 0; k < targets.length && ticket === turn; k += 8) {
      const result = await get(`marks?q=${encodeURIComponent(q)}&pages=${targets.slice(k, k + 8)}`).catch(() => null);
      if (!result || ticket !== turn) return;
      for (const { page, rects } of result.pages) {
        const layer = $(".vw-marks", elements[page - 1]);
        if (layer) draw(layer, html`${marks(rects, "vw-mark")}`);
      }
    }
  }
  function visit(index) {
    if (!hits.length) return;
    hit = (index + hits.length) % hits.length;
    find(".vw-find [role=status]").textContent = t("{n} / {total} pages", { n: hit + 1, total: hits.length });
    pageTo(hits[hit].page);
    mark(turn);
  }
  function search({ target }) {
    clear();
    const ticket = turn, status = find(".vw-find [role=status]"), list = find(".vw-hits"), q = target.value.trim();
    draw(list, "");
    status.textContent = q ? "…" : "";
    if (!q) return;
    timer = setTimeout(async () => {
      try {
        const result = await get("search?q=" + encodeURIComponent(q));
        if (ticket !== turn) return;
        hits = result.hits;
        if (!hits.length) { status.textContent = t("No matches"); return; }
        draw(list, html`${hits.map(({ page, before, match, after }, i) => html`<li><button type="button" data-vw="hit" data-at="${i}">${t("p. {n}", { n: page })} ${before}<mark>${match}</mark>${after}</button></li>`)}`);
        visit(0);
      } catch (error) { if (ticket === turn) status.textContent = error.message; }
    }, 140);
  }
  commands.find = () => {
    clear();
    if (find(".vw-find")) { draw(extra, ""); focus(); return; }
    outer(null);
    draw(extra, html`<div class="vw-find"><input type="search" maxlength="200" placeholder="${t("Search in document")}" aria-label="${t("Search in document")}"><span role="status"></span>
      ${tool("prev", t("Previous match"), "back")}${tool("next", t("Next match"), "chevron")}${tool("close", t("Close"), "x")}</div><ul class="vw-hits"></ul>`);
    const field = find(".vw-find input");
    field.oninput = search;
    field.focus();
  };
  commands.close = commands.find;
  commands.hit = (button) => visit(Number(button.dataset.at));
  commands.next = () => visit(hit + 1);
  commands.prev = () => visit(hit - 1);
  return { refresh, press(e) {
    if (e.key === "Escape" && ink && ink.escape()) return true;
    if (e.key === "Escape" && find(".vw-find")) commands.find();
    else if (e.key === "Enter" && e.target.matches(".vw-find input")) visit(hit + (e.shiftKey ? -1 : 1));
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") { if (!find(".vw-find")) commands.find(); find(".vw-find input").select(); }
    else return false;
    return true;
  } };
}
