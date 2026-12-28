// Sources or files as folders beside each other. Topics are the folders; the
// formats and the search only show the same entries another way. The quick look
// leafs through them without opening one.
import { $, $$, ACTIONS, S, api, ask, cover, createOnce, date, descriptionKey, draw, entryLine, fileUrl, fill, guard, highlight, html, hueOf, icon, inside, isTopic, item, kindIcon, kindName, markdown, moves, openDialog, plain, publicView, reload,
  sourceDescription, sourceDomain, t, tc, tn, toast, trail, update, watch } from "../core.js";
import { descriptionOf, missingDescription, needsDescription } from "../../shared/descriptions.mjs";
import { descriptionBlock } from "../entry/descriptions.js";
import { column, folderRow, rowFor } from "../core/columns.js";
import { openItem, part } from "../parts.js";
import { addressArt, roomMark } from "./rooms.js";

const names = new Intl.Collator("de", { numeric: true, sensitivity: "base" }), lower = (text) => text.toLocaleLowerCase("de");
const STILL = { preventScroll: true }, NEAREST = { block: "nearest", inline: "nearest" };
const wayText = (topics) => topics.map(({ title }) => title).join(" › ") || t("Project level");
const formatLine = (entry) => sourceDomain(entry) || entry.fileName || kindName(entry);
/** A small button with these attributes; `tool` makes one for the library itself. */
const small = (does, sign, label, more = "") => html`<button class="lib-tool${more}" ${does} title="${label}" aria-label="${label}">${icon(sign, 17)}</button>`;
const tool = (name, sign, label, state) => small(html`type="button" data-lib="${name}" ${state}`, sign, label);
const pressed = (is) => html`aria-pressed="${!!is}"`, off = (is) => is && "disabled";
/** Dialogs close and rooms open a moment after the key press. Whoever has moved on by then keeps their place. */
const handOver = (from, to) => { if ([from, document.body].includes(document.activeElement)) to?.focus(STILL); };

/** Makes a topic in the open folder and goes there. */
async function newFolder(section, parent) {
  const { project: { id, rev }, generation } = S.data;
  let made;
  const save = async () => {
    const title = $("#lib-name").value.trim();
    if (!title) return false;
    made = await createOnce("POST", `/api/projects/${id}/items`, { kind: "topic", title, parent, expected_revision: rev });
  };
  if (!await ask(t("New topic folder"), html`<p class="hint">${t("The folder also appears as a topic in the mind map under “{title}”.", { title: item(parent)?.title ?? t("Project level") })}</p>
    <input id="lib-name" aria-label="${t("Folder name")}" required autofocus maxlength="500" placeholder="${t("Folder name")}">`, t("Create"), { save })) return;
  await reload();
  // The board has been drawn anew; its new library enters the folder.
  if (S.data?.project.id === id && S.data.generation === generation && item(made.id)) ACTIONS.area({ dataset: { section, filter: made.id } });
}

/**
 * Fills one room. `view` is where the person is in it and stays with the board: { at, picked, query, alpha, gallery, offsets, history, step, details },
 * `at` being "all", a topic or a format. `enter` opens the room. Returns show(target), which goes there, and close().
 */
export function bindLibrary(root, room, view, { covers, remember, enter }) {
  // Sources and files may contain the same entry. A DOM node can only be in one of them.
  const covered = new Map();
  const lib = $(".library", root), { key, label, sign, list: all, formats: groups, folders, tally, way, ink } = room, own = new Map(all.map((entry) => [String(entry.id), entry])), asked = new WeakSet();
  let formats = groups, pending;
  if (!publicView && key === "documents") {
    const missing = all.filter(missingDescription);
    if (missing.length) {
      pending = { id: "missing", name: t("Description needed"), sign: "edit", items: missing };
      formats = [pending, ...groups];
    }
  }
  const known = (at) => (at === "all" || isTopic(item(at)) || formats.some(({ id }) => id === at) ? String(at) : "all");
  Object.assign(view, { query: "", offsets: {}, history: ["all"], step: 0, ...view, at: known(view.at) });
  /** The topic the person is in with all above it, the words of the search, the folders inside and the entries it leaves; then the chosen one, its row and the one being dragged. */
  let id, path, format, title, words, inner, list, shown, row, drag;

  // ── What is shown ─────────────────────────────────────────

  function place() {
    id = Number(view.at) || null;
    path = id ? trail(id).filter(isTopic) : [];
    format = formats.find((each) => each.id === view.at);
    title = format?.name ?? path.at(-1)?.title ?? t("All entries");
    words = lower(view.query).trim().split(/\s+/).filter(Boolean);
    inner = id && !words.length ? folders.get(id) ?? [] : [];
    // A search looks into the folders below as well.
    const lies = (above) => !id || (words.length ? above.some((topic) => topic.id === id) : above.at(-1)?.id === id);
    list = (format?.items ?? all).filter((entry) => {
      const text = words.length > 0 && lower([entry.title, formatLine(entry), entry.url, descriptionOf(entry)?.text, wayText(way(entry))].join(" "));
      return lies(way(entry)) && words.every((word) => text.includes(word));
    }).sort((a, b) => (view.alpha ? 0 : b.updated.localeCompare(a.updated)) || names.compare(a.title, b.title) || a.id - b.id);
  }
  function bar() {
    const under = html`data-parent="${id ?? ""}"`, [kind, add] = key === "sources" ? ["source", t("New source")] : ["document", t("New document")];
    return html`<div class="room-title">${roomMark(key)}<div><h2>${label}</h2> <span>${entryLine(all.length)}</span></div></div>${ink}
      <label class="lib-search">${icon("search", 16)}<input type="search" aria-keyshortcuts="/" placeholder="${t("Search")}" aria-label="${t("Search in {label}", { label })}"><kbd>/</kbd></label>
      ${tool("sort", "sort", view.alpha ? t("Sort by date modified") : t("Sort by name"), pressed(view.alpha))}${!publicView && html`${tool("folder", "folderPlus", t("Create topic folder"))}${
        small(html`data-act="capture" ${under}`, "upload", t("Import here"))}${small(html`data-act="new" data-kind="${kind}" ${under}`, "plus", add, " lib-create")}`}`;
  }
  function pathbar() {
    const nth = list.indexOf(shown), many = nth >= 0 && list.length > 1, steps = format ? [{ id: format.id, title }] : path, last = steps.length - 1;
    return html`<div class="lib-history">${tool("back", "chevron", t("Back"), off(!view.step))}${tool("forward", "chevron", t("Forward"), off(view.step === view.history.length - 1))}</div>
      <button class="lib-home" data-lib="home">${icon("folder", 16)} ${t("Folders")}</button>
      ${tool("left", "chevron", t("Previous column"))}${tool("right", "chevron", t("Next column"))}${tool("up", "back", t("Parent folder"), view.at === "all" && "hidden")}
      <nav aria-label="${t("Folder path")}"><button data-folder-id="all" data-target="" ${last < 0 && html`title="${t("Library")}"`}>${icon("folder", 15)} ${t("Library")}</button>${steps.map((step, k) => html`${
        icon("chevron", 13)}<button data-folder-id="${step.id}" ${id && html`data-target="${step.id}"`} ${k === last && html`title="${title}"`}>${step.title}</button>`)}</nav>
      <div class="lib-switch">${tool("list", "columns", t("Columns"), pressed(!view.gallery))}${tool("gallery", "dashboard", t("Gallery"), pressed(view.gallery))}</div>
      <div class="room-pager" role="group" aria-label="${t("Browse previews")}" ${!many && "hidden"}>${tool("prev", "chevron", t("Previous entry"), off(nth < 1))}<span aria-live="polite">${
        many && t("{position} of {count}", { position: nth + 1, count: list.length })}</span>${tool("next", "chevron", t("Next entry"), off(nth === list.length - 1))}</div>`;
  }
  const foot = () => html`<span>${inner.length > 0 && `${tn(inner.length, "{n} folder", "{n} folders")} · `}${tn(list.length, "{n} entry", "{n} entries")}</span>${shown && html`
    <button data-lib="reveal" title="${t("Go to location")}">${icon("folder", 14)} ${wayText(way(shown))}</button>
    <button data-lib="look" title="${t("Space bar")}">${icon("expand", 15)} ${t("Preview")}</button>
    <button data-lib="open">${t("Open")} ${icon("chevron", 14)}</button>`}`;

  function columns() {
    const titles = new Set(), twice = new Set();
    for (const entry of list) (titles.has(entry.title) ? twice : titles).add(entry.title);
    const rows = (topics = []) => topics.map((topic) => folderRow({ id: topic.id, name: topic.title, count: tally(topic.id), active: path.some((step) => step.id === topic.id) }));
    const line = (entry) => {
      const topic = way(entry).at(-1), where = wayText(way(entry)), located = words.length > 0 || twice.has(entry.title);
      const kind = view.gallery && entry.fileName?.includes(".") ? entry.fileName.split(".").pop().toUpperCase() : formatLine(entry), said = located ? `${kind} · ${where}` : kind;
      const description = descriptionOf(entry), missing = !publicView && needsDescription(description), hint = [missing && t("Description needed"), description?.text].filter(Boolean).join(" · ");
      return html`<button class="collection-entry" role="option" aria-selected="false" data-file="${entry.id}" data-id="${entry.id}" draggable="${!publicView}" title="${entry.title} · ${where}${hint ? " · " + hint : ""}">${cover(entry)}<span class="caption"><b>${highlight(entry.title, words)}</b>
        <small class="${missing && "needed"}">${highlight(hint || (said === entry.title ? kindName(entry) : said), words)}</small></span>${topic && !id && !located && !view.gallery && html`<span class="room-origin" style="--h:${hueOf(topic.id)}">${topic.title}</span>`}</button>`;
    };
    const filterRow = each => folderRow({ ...each, count: each.items.length, active: each === format });
    const home = html`${folderRow({ id: "all", name: t("All entries"), count: all.length, sign, active: view.at === "all" })}${pending && filterRow(pending)}${folders.size > 0 && html`<h4>${t("Topic folders")}</h4>${rows(folders.get(null))}`}
      <h4>${t("File types")}</h4>${groups.map(filterRow)}`;
    const empty = !inner.length && !list.length && html`<div class="lib-empty">${icon(words.length ? "search" : "folder", 30)} ${words.length ? t("No matches") : t("This folder is empty.")}${
      !words.length && !publicView && html`<button data-act="capture" data-parent="${id ?? ""}">${t("Import files")}</button>`}</div>`;
    return html`${column("home", tc("library column", "Browse"), home)}${path.slice(0, -1).map((topic) => column(topic.id, topic.title, rows(folders.get(topic.id))))}${
      column(view.at, title, html`${rows(inner)}<div class="lib-files" role="listbox" aria-label="${title}">${list.map(line)}</div>${empty}`)}`;
  }
  /** Beside the columns: the chosen entry, or the topic of an empty folder. */
  function details() {
    const onMap = (at) => html`<button class="lib-map" data-act="node" data-id="${at}">${icon("tree", 16)} ${t("Show in the mind map")}</button>`;
    if (!shown) return html`${id && !words.length && html`<div class="board-scroll lib-folder-info"><i class="folder-shape" style="--folder-hue:${hueOf(id)}"></i><h3>${title}</h3>
      <p>${tn(inner.length, "{n} subfolder", "{n} subfolders")} · ${tn(tally(id), "{n} entry", "{n} entries")}</p>${onMap(id)}</div>`}`;
    const { file, url, body } = shown, site = sourceDomain(shown), act = (name, glyph, does) => small(html`data-act="${name}" data-id="${shown.id}"`, glyph, does);
    return html`<div class="board-scroll">${key === "sources" && html`<button class="lib-to-list" data-lib="entries">${icon("back", 15)} ${t("Entries")}</button>`}
      <button class="lib-peek" data-lib="look" aria-label="${t("Quick look")}">${cover(shown)}${site && html`<span class="lib-address">${addressArt(shown.id)}<b>${site}</b>
        <span data-src-desc="${descriptionKey(shown)}">${sourceDescription(shown)}</span> <small>${url}</small></span>`}<span>${icon("expand", 16)}</span></button>
      <h3>${shown.title}</h3><p>${formatLine(shown)}</p>
      <div class="lib-actions"><button class="btn primary" data-lib="open">${t("Open")}</button>${tool("look", "expand", t("Quick look (space bar)"))}${file && act("item-download", "download", t("Download"))}${!publicView && act("item-move", "move", t("Move"))}</div>
      <dl><dt>${t("Modified")}</dt><dd>${date(shown.updated)}</dd><dt>${t("Folder")}</dt><dd><button data-lib="reveal">${wayText(way(shown))}</button></dd></dl>
      ${descriptionBlock(shown, true)}${onMap(shown.id)}${body && !file && url && html`<p class="lib-summary">${plain(body).slice(0, 480)}</p>`}</div>`;
  }

  place();
  fill(lib, html`<header class="lib-bar">${bar()}</header><div class="lib-pathbar">${pathbar()}</div><div class="lib-body"><div class="lib-track" data-scroll-track></div><aside class="lib-inspector" data-scroll-column></aside></div><footer class="lib-footer"></footer>`);
  const [head, trailbar, { children: [track, inspector] }, end] = lib.children, search = $("input", head), nav = $("nav", trailbar), button = (name) => $(`[data-lib="${name}"]`, lib);
  const results = (el) => words.length > 0 && el === track.lastElementChild, last = () => $(".lib-column:last-child button", track);

  function dress(within, size) {
    for (const el of $$(".cover", within)) {
      const name = `${size} ${el.dataset.preview} ${own.get(el.dataset.preview).updated}`, kept = covered.get(name) ?? el;
      covered.set(name, kept);
      if (kept !== el) el.replaceWith(kept);
      if (!asked.has(kept) && kept.firstElementChild?.localName === "svg") covers.observe(kept);
      asked.add(kept);
    }
  }
  function edges() {
    const { scrollLeft, scrollWidth, clientWidth } = track;
    button("home").setAttribute("aria-pressed", scrollLeft < 1);
    button("left").disabled = scrollLeft < 1;
    button("right").disabled = scrollWidth - clientWidth - scrollLeft < 1;
  }
  let width;
  function align() {
    width = track.clientWidth;
    if (!width) return;
    const column = view.column && [...track.children].find(el => el.dataset.col === view.column);
    track.scrollLeft = column ? column.offsetLeft : track.scrollWidth;
    nav.scrollLeft = nav.scrollWidth;
    edges();
  }
  /** On a small screen a source and the list take turns. */
  const alone = (is) => lib.classList.toggle("source-details", view.details = is);

  /** Chooses an entry of the list, or nothing in an empty place. Only what tells about it is drawn. */
  function choose(entry, reveal = false) {
    const fresh = shown && entry && shown !== entry;
    shown = entry;
    view.picked = entry && String(entry.id);
    row?.setAttribute("aria-selected", "false");
    row = entry && $(`[data-file="${entry.id}"]`, track);
    row?.setAttribute("aria-selected", "true");
    if (reveal) row?.scrollIntoView(NEAREST);
    draw(trailbar, pathbar());
    draw(end, foot());
    fill(inspector, details());
    dress(inspector, "large");
    if (fresh && moves() && !lib.closest(".flat")) inspector.firstElementChild.animate([{ opacity: .64, translate: "0 5px" }, { opacity: 1, translate: "none" }], { duration: 195, easing: "cubic-bezier(.2,.8,.25,1)" });
    edges();
    remember();
  }
  /** Draws the place, or after a change of `fields` another one. */
  function lay(fields) {
    if (fields) delete view.column;
    Object.assign(view, fields);
    place();
    alone(!fields && !!view.details);
    lib.dataset.parent = id ?? "";
    lib.classList.toggle("gallery-mode", !!view.gallery);
    if (search.value !== view.query) search.value = view.query;
    draw(head, bar());
    fill(track, columns());
    for (const el of track.children) $(".board-scroll", el).scrollTop = results(el) ? 0 : view.offsets[el.dataset.col] ?? 0;
    dress(track, "small");
    choose(list.find((entry) => String(entry.id) === view.picked) ?? list[0]);
    align();
  }

  // ── Moving about ──────────────────────────────────────────

  const resort = (fields) => { lay(fields); row?.scrollIntoView(NEAREST); };
  function go(to, push = true) {
    const at = known(to);
    if (push && at !== view.at) {
      const history = [...view.history.slice(0, view.step + 1), at].slice(-100);
      Object.assign(view, { history, step: history.length - 1 });
    }
    lay({ at, picked: null, query: "" });
  }
  const travel = (by) => go(view.history[view.step += by], false);
  /** Chooses the next entry (1) or the one before (-1). */
  function leaf(by) {
    const next = list[list.indexOf(shown) + by];
    if (next) choose(next, true);
    return next;
  }
  function turn(by) {
    leaf(by);
    if (button(by < 0 ? "prev" : "next").disabled) button(by < 0 ? "next" : "prev").focus(STILL);
  }
  function slide(by) {
    const starts = [...track.children].map(({ offsetLeft }) => offsetLeft), { scrollLeft: at, scrollWidth } = track;
    track.scrollLeft = by > 0 ? starts.find((x) => x > at + 1) ?? scrollWidth : starts.findLast((x) => x < at - 1) ?? 0;
  }

  /** Leafs through the list in the viewer of the editor. */
  async function look() {
    if (!shown) return;
    const opener = document.activeElement, dialog = $("#dialog"), close = () => dialog.close();
    const [{ viewer, mountViewers, linkCard, mountLinkCards }, { canEdit, editItem }] = await Promise.all([part("viewer"), part("editor")]);
    const top = () => html`${tool("prev", "chevron", t("Back"), off(shown === list[0]))}<span>${list.indexOf(shown) + 1} / ${list.length}</span>${tool("next", "chevron", t("Next"), off(shown === list.at(-1)))}
      <h2 id="dialog-heading" aria-live="polite">${shown.title}</h2><button class="btn primary" value="open">${t("Open")}</button>${tool("close", "x", t("Close preview"))}`;
    const closed = openDialog(html`<div class="quick-look"><div class="quick-bar">${top()}</div><div class="quick-content" tabindex="-1"></div><div class="quick-summary"></div></div>`, true), [quick] = $("form", dialog).children, content = $(".quick-content", quick);
    function paint() {
      const { file, fileName, url } = shown, mime = shown.mime ?? "";
      const frame = String((file && mime === "image/svg+xml" ? html`<img class="quick-vector" src="${fileUrl(shown)}" alt="${shown.title}">` : viewer(shown)) || "");
      fill(content, frame || html`<article class="md">${file ? html`<p>${icon(kindIcon(shown))} ${fileName}</p>` : linkCard(shown) || (url && html`<p>${url}</p>`)}${markdown(shown.body ?? "", inside(shown))}</article>`);
      mountLinkCards(content);
      if (frame) return mountViewers(content);
      const article = $("article", content), add = (markup) => article.insertAdjacentHTML("beforeend", markup);
      if (file && (mime.startsWith("text/") || mime === "application/json")) api("GET", `/api/items/${shown.id}/text`).then(({ text, truncated }) => {
        if (/\.md$/i.test(fileName)) add(markdown(text));
        else if (text) article.append(Object.assign(document.createElement("pre"), { textContent: text }));
        if (truncated) add(html`<p class="vw-note">${t("Showing the beginning; the rest is in the original.")}</p>`);
      }, () => { /* the editor offers the original */ });
    }
    function show() {
      draw($(".quick-bar", quick), top());
      fill($(".quick-summary", quick), descriptionBlock(shown, !!shown.file));
      paint();
      content.scrollTop = 0;
      content.focus(STILL);
    }
    quick.addEventListener("click", event => {
      const { target } = event;
      if (target.closest("[data-act=describe-entry]")) {
        event.stopPropagation();
        dialog.close("describe");
        return;
      }
      const name = target.closest("[data-lib]")?.dataset.lib, { id: from } = shown;
      if (name === "close" || target.closest("[data-act=follow], [data-act=versions]")) return close();
      if (name) return leaf(name === "prev" ? -1 : 1) && show();
      // A click into the text goes on to write in it, once the dialog has given the focus back.
      if (!canEdit(shown) || !target.closest("article.md, .ed-filetext, .vw-table .vw-body") || target.closest("a, input, button, .embed") || String(getSelection()).trim()) return;
      close();
      setTimeout(() => editItem(from));
    }, true);
    $("form", dialog).onkeydown = (e) => {
      // The space bar still presses the button that has the focus.
      if (e.defaultPrevented || e.target.matches("input, select, textarea") || (e.key === " " && e.target.closest("button, a, summary"))) return;
      if (e.key === " ") close();
      else if (/^Arrow(Left|Right)$/.test(e.key)) { if (leaf(e.key === "ArrowLeft" ? -1 : 1)) show(); }
      else return;
      e.preventDefault();
    };
    show();
    // Text from another entry arrives later. Whoever reads on keeps their place.
    watch(quick, () => { const { scrollTop } = content; if (!shown.file && shown.body.includes("[[#")) { paint(); content.scrollTop = scrollTop; } });
    const action = await closed;
    quick.remove();
    if (action === "open") open();
    if (action === "describe" && lib.isConnected) await ACTIONS["describe-entry"]({ dataset: { id: shown.id } });
    if (lib.isConnected && !dialog.open && $("#editor").hidden) handOver(opener, row);
  }
  const open = () => openItem(shown.id, { keepPlace: true });
  const commands = {
    look, open, reveal() { const entry = shown; go(way(entry).at(-1)?.id ?? "all"); choose(entry, true); },
    entries() { alone(false); row?.focus(STILL); }, home() { alone(false); track.scrollLeft = track.scrollLeft > 1 ? 0 : track.scrollWidth; },
    up: () => go(path.at(-2)?.id ?? "all"), back: () => travel(-1), forward: () => travel(1), left: () => slide(-1), right: () => slide(1), prev: () => turn(-1), next: () => turn(1),
    folder: () => newFolder(key, id), sort: () => resort({ alpha: !view.alpha }), list: () => resort({ gallery: false }), gallery: () => resort({ gallery: true }),
  };

  // ── Pointer and keys ──────────────────────────────────────

  lib.onclick = guard(async ({ target, detail }) => {
    const { act, file, folderId, lib: name } = target.closest("button")?.dataset ?? {};
    if (act) return;
    if (folderId) {
      go(folderId);
      (detail ? $(`[data-folder-id="${folderId}"]`, track) : last())?.focus({ preventScroll: detail > 0 });
    } else if (file) {
      choose(own.get(file));
      if (getComputedStyle(inspector).display !== "none") return;
      if (key !== "sources") return look();
      alone(true);
      button("entries").focus(STILL);
    } else await commands[name]?.();
  });
  lib.ondblclick = ({ target }) => { if (target.closest("[data-file]")) open(); };
  search.oninput = () => lay({ query: search.value });

  /** What a key does here; `false` leaves it to the page. */
  function press({ key: name, target: el, ctrlKey, metaKey, altKey }) {
    const from = el.closest(".lib-column"), entry = own.get(el.dataset.file), arrow = { ArrowLeft: -1, ArrowRight: 1 }[name];
    if ((ctrlKey || metaKey) && name.toLowerCase() === "f") { enter(); search.focus(); return search.select(); }
    if (ctrlKey || metaKey || altKey) return false;
    if (el === root) return name === " " ? look() : ["ArrowDown", "ArrowRight", "Enter"].includes(name) && (row ?? last())?.focus();
    if (el === search) {
      if (name === "Escape" && search.value) lay({ query: "" });
      else if (name !== "ArrowDown" && name !== "Enter") return false;
      return row?.focus();
    }
    if (arrow && el.closest(".room-pager")) return turn(arrow);
    if (!from) return false;
    if (entry && ["Enter", " ", "ArrowRight"].includes(name)) { choose(entry); return name === "Enter" ? open() : look(); }
    if (arrow > 0) return el.click();
    if (arrow < 0) {
      const before = from.previousElementSibling?.dataset.col, { col } = from.dataset;
      if (before) go(before);
      return $(`[data-folder-id="${col}"]`, track)?.focus();
    }
    if (!/^(ArrowUp|ArrowDown|Home|End)$/.test(name)) return false;
    const rows = $$("button", from), next = rowFor(name, rows, rows.indexOf(el));
    next?.focus();
    if (next?.dataset.file) choose(own.get(next.dataset.file));
  }
  root.onkeydown = (e) => { if (press(e) !== false) { e.preventDefault(); e.stopPropagation(); } };
  track.addEventListener("scroll", ({ target: el }) => {
    if (el === track) {
      if (width && track.clientWidth === width && track.firstElementChild?.offsetWidth === width) {
        view.column = track.children[Math.round(track.scrollLeft / width)]?.dataset.col;
        remember();
      }
      return edges();
    }
    const from = el.closest(".lib-column");
    if (results(from)) return;
    view.offsets[from.dataset.col] = el.scrollTop;
    remember();
  }, true);
  const resize = new ResizeObserver(() => { if (track.clientWidth !== width) align(); });
  resize.observe(track);

  const mark = (el) => { $(".receiving", lib)?.classList.remove("receiving"); el?.classList.add("receiving"); };
  lib.ondragstart = ({ target, dataTransfer }) => {
    drag = !publicView && own.get(target.closest?.("[data-file]")?.dataset.file);
    if (!drag) return;
    dataTransfer.effectAllowed = "move";
    dataTransfer.setData("application/x-astwerk-library", drag.id);
  };
  lib.ondragleave = () => mark();
  lib.ondragend = () => { drag = null; mark(); };
  lib.ondragover = lib.ondrop = guard(async (e) => {
    if (!drag) return;
    e.preventDefault();
    e.stopPropagation();
    mark();
    const { id: moved, parent: before } = drag, folder = e.target.closest("[data-target]"), parent = Number(folder?.dataset.target) || null;
    // Not where it lies already, and nothing goes into itself.
    if (!folder || parent === before || trail(parent).some((above) => above.id === moved)) return;
    if (e.type === "dragover") { e.dataTransfer.dropEffect = "move"; return mark(folder); }
    drag = null;
    if (await update(moved, { parent, previous: { parent: before } })) toast(t("Moved to “{title}”", { title: item(parent)?.title ?? t("Project level") }), "", { label: t("Undo"), run: () => update(moved, { parent: before, previous: { parent } }) });
  });

  lay();
  return {
    show(target = null) {
      if (target !== null) go(target);
      enter();
      // The camera shows the room with its next frame, and it cannot take the focus before. Along the bar of the rooms the focus stays there.
      const from = document.activeElement;
      if (!from?.closest(".room-nav")) requestAnimationFrame(() => handOver(from, root));
    },
    close: () => resize.disconnect(),
  };
}
