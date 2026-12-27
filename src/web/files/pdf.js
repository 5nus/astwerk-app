// PDF pages, text and passages all use coordinates relative to the same
// page. Only pages near the viewport need a raster image and selectable text.
import { $, $$, S, ask, draw, guard, html, insertItem, kindLabel, loading, notice, publicView, safeUrl, saveAndReload, t, tn, topicOptions } from "../core.js";
import { findQuote, MAX_QUOTE, passageBody, passagesOf, searchable } from "../../shared/quote.js";

const box = ([x, y, w, h]) => `left:${100 * x}%;top:${100 * y}%;width:${100 * w}%;height:${100 * h}%`;
const marks = (rects, name) => rects.map((rect) => html`<span class="${name}" style="${box(rect)}"></span>`);
const measure = document.createElement("canvas").getContext("2d");
measure.font = "100px sans-serif";
function textLayer(runs, ratio) {
  return runs.map(({ text, box: [x, y, w, h], end }) => {
    const size = 100 * h * ratio, width = size * measure.measureText(text).width;
    return html`<span style="left:${x * 100}%;top:${y * 100}%;font-size:${size}cqw;transform:scaleX(${width ? w * 10000 / width : 1})">${text}</span>${end && html`<br>`}`;
  });
}

// Keep long quotes out of URLs. Locate them in the text layer that was
// already loaded for selecting the passage, including line breaks.
function highlights(runs, notes) {
  let text = "";
  const parts = runs.map(({ text: value, box, end }) => {
    const at = text.length;
    text += value + (end ? "\n" : "");
    return { at, box, size: value.length };
  });
  return notes.map(({ quote, id }) => {
    const found = findQuote(text, quote);
    if (!found) return false;
    const [start, end] = found;
    return html`<div data-highlight="${id}">${marks(parts.flatMap(({ at, size, box: [x, y, w, h] }) => {
      const first = Math.max(0, start - at), last = Math.min(end - at, size);
      return last <= first ? [] : [[x + w * first / size, y, w * (last - first) / size, h]];
    }), "vw-note-mark")}</div>`;
  });
}

function keep(entry, page, quote) {
  return ask(t("Save passage"), html`<blockquote>${quote}</blockquote>
    <label>${t("Comment")}<textarea id="ps-comment" autofocus rows="3"></textarea></label>
    <label>${t("Topic")}<select id="ps-parent">${topicOptions(entry.parent ?? null)}</select></label>
    <label>${t("Type")}<select id="ps-kind">${["note", "finding", "question", "decision"].map((kind) => html`<option value="${kind}">${kindLabel(kind)}</option>`)}</select></label>`,
  t("Save"), { save: () => {
    const comment = $("#ps-comment").value.trim(), parent = $("#ps-parent").value;
    return saveAndReload(insertItem({ title: (comment || quote).split("\n")[0].slice(0, 180), kind: $("#ps-kind").value, parent: parent === "auto" ? "auto" : Number(parent) || null,
      body: passageBody({ quote, comment, label: entry.fileName, sha: entry.file, page }), links: [{ to: entry.id }] }));
  } });
}

function bookmarks(entries) {
  return html`<ul>${entries.map(({ title, page, url, children }) => html`<li>${page ? html`<button type="button" data-vw="jump" data-to="${page}">${title}</button>` :
    url && safeUrl(url) ? html`<a href="${safeUrl(url)}" target="_blank" rel="noreferrer">${title}</a>` : title}${children?.length > 0 && bookmarks(children)}</li>`)}</ul>`;
}

export function pdf({ model, entry, tools, tool, body, find, image, get, commands, focus, stepper, current, pageTo }) {
  const panel = find(".vw-panel"), extra = find(".vw-extra"), layers = new Map(), { pages, outline } = model;
  let notes = [], side, turn = 0, timer, hits = [], hit = 0, selected;
  draw(tools, html`${outline.length > 0 && tool("outline", t("Contents"), "outline")}${tool("find", t("Search in document"), "search")}${tool("notes", t("Passages"), "note")}`);
  draw(body, html`${pages.map(({ number, width, height }) => html`<div class="vw-page" data-page="${number}" style="aspect-ratio:${width}/${height}"></div>`)}`);
  const elements = $$(".vw-page", body);
  function paint(n) {
    const layer = layers.get(n);
    if (layer) draw($(".vw-underlines", elements[n - 1]), html`${highlights(layer.runs, notes.filter(({ page }) => page === n))}`);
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
    } catch { /* A page without a text layer is still readable. */ }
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
  function list() {
    draw(panel, html`<h4>${tn(notes.length, "{n} passage", "{n} passages")}</h4>${notes.map(({ page, quote, comment, id }) => html`
      <button class="vw-passage-jump" type="button" data-vw="jump" data-to="${page}" data-note="${id}">${t("p. {n}", { n: page })}<q>${quote}</q>${comment}</button>`)}`);
  }
  function refresh() {
    const next = S.data.items.flatMap(({ body, id }) => body?.includes(entry.file) ? passagesOf(body).filter(({ sha }) => sha === entry.file).map((part) => ({ ...part, id })) : []);
    if (JSON.stringify(notes) === JSON.stringify(next)) return;
    notes = next.sort((a, b) => a.page - b.page);
    for (const n of layers.keys()) paint(n);
    if (side === "notes") list();
  }
  function outer(name) {
    side = name === side ? null : name;
    panel.hidden = !side;
    if (side === "notes") list();
    if (side === "outline") draw(panel, html`<nav class="vw-outline">${bookmarks(outline)}</nav>`);
  }
  commands.notes = () => outer("notes");
  commands.outline = () => outer("outline");
  commands.jump = ({ dataset: { to, note } }) => {
    pageTo(Number(to));
    for (const el of $$(`[data-highlight="${note}"] .vw-note-mark`, elements[to - 1])) {
      el.classList.add("flash");
      setTimeout(() => el.classList.remove("flash"), 1800);
    }
  };

  function selection() {
    const range = getSelection(), page = range?.anchorNode?.parentElement?.closest(".vw-page");
    find(".vw-quote")?.remove();
    if (!page || !body.contains(page) || !page.contains(range.focusNode) || range.isCollapsed) return;
    const quote = searchable(range.toString()).slice(0, MAX_QUOTE);
    if (!quote) return;
    selected = { page: Number(page.dataset.page), quote };
    const rect = range.getRangeAt(0).getBoundingClientRect(), top = rect.bottom - page.getBoundingClientRect().top;
    page.insertAdjacentHTML("beforeend", html`<button type="button" data-vw="quote" class="btn primary vw-quote" style="top:${Math.min(top + 6, page.clientHeight - 42)}px">${t("Save passage")}</button>`);
  }
  if (!publicView) {
    body.onpointerup = body.onkeyup = (e) => { if (!e.target.closest(".vw-quote")) setTimeout(selection, 0); };
    commands.quote = async (button) => {
      button.remove();
      await keep(entry, selected.page, selected.quote);
      refresh();
    };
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
    if (e.key === "Escape" && find(".vw-find")) commands.find();
    else if (e.key === "Enter" && e.target.matches(".vw-find input")) visit(hit + (e.shiftKey ? -1 : 1));
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") { if (!find(".vw-find")) commands.find(); find(".vw-find input").select(); }
    else return false;
    return true;
  } };
}
