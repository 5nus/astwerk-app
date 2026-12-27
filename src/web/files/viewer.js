// An open sheet, a second one beside it and quick look can show the same file.
// Each keeps its own place, zoom and pending requests until its file changes.
import { $, $$, api, downloadUrl, draw, fetchLinks, fileUrl, guard, html, icon, isWebSource, item, loading, markdown, notice, openDialog, retryable, serverText, sourceDomain, t, viewerKind } from "../core.js";
import { ARTICLE_HEADINGS } from "../core/article.js";
import { office } from "./office.js";
import { pdf } from "./pdf.js";

const mounted = new WeakMap();
let wanted;
export const seek = (file, page) => { wanted = { file, page }; };
export const waitingSheet = (kind, label) => html`<div class="vw-wait ${kind}">${loading(label)}</div>`;
export const viewer = (i, gallery) => viewerKind(i) && html`<div data-viewer="${i.id}" data-key="file-${i.id}-${i.file}"></div>${gallery}`;
const tool = (id, label, sign, disabled = false) => html`<button type="button" class="vw-tool" data-vw="${id}" title="${label}" aria-label="${label}" ${disabled && "disabled"}>${icon(sign, 17)}</button>`;

function mount(host, entry) {
  const kind = viewerKind(entry), path = `/api/items/${entry.id}/`;
  draw(host, html`<div class="viewer vw-${kind}" data-kind="${kind}" role="region" aria-label="${entry.fileName}">
    <div class="vw-bar"><div class="vw-info"></div><div class="vw-controls"><div class="vw-tools"></div>
      ${tool("out", t("Zoom out"), "minus")}${tool("fit", t("Fit to width"), "fit")}${tool("in", t("Zoom in"), "plus")}
      <a class="vw-tool" href="${fileUrl(entry)}" download="${entry.fileName}" aria-label="${t("Download")}" title="${entry.fileName}">${icon("download", 17)}</a>
      ${tool("wide", t("Enlarge"), "expand")}</div></div>
    <div class="vw-extra"></div><div class="vw-stage"><div class="vw-body" tabindex="0">${waitingSheet(kind)}</div><aside class="vw-panel" hidden></aside></div>
  </div>`);
  const frame = host.firstChild, find = (selector) => $(selector, frame), body = find(".vw-body"), info = find(".vw-info"), tools = find(".vw-tools");
  const get = (route) => api("GET", path + route), image = (query) => downloadUrl(`${path}preview?width=1280&${query}`);
  const focus = () => body.focus({ preventScroll: true });
  let zoom = 1, position = 1, count = 0, pageTo, press, refresh;
  function scale(level) {
    zoom = Math.min(4, Math.max(.4, level));
    frame.style.setProperty("--zoom", zoom);
    if (count) pageTo(position);
  }
  function wide() {
    const button = find("[data-vw=wide]"), open = frame.classList.toggle("wide");
    if (open) { frame.popover = "manual"; frame.showPopover(); }
    else { frame.hidePopover(); frame.removeAttribute("popover"); }
    button.title = button.ariaLabel = open ? t("Close enlarged view") : t("Enlarge");
    draw(button, icon(open ? "x" : "expand", 17));
    if (count) pageTo(position);
    focus();
  }
  const commands = { wide, in: () => scale(zoom * 1.25), out: () => scale(zoom / 1.25), fit: () => scale(1) };
  function current(n) {
    if (!host.hasAttribute("data-viewer")) return; // the outgoing sheet is inert
    position = n;
    const field = find(".vw-number");
    if (field && field !== document.activeElement) field.value = n;
    find("[data-vw=back]").disabled = n <= 1;
    find("[data-vw=forward]").disabled = n >= count;
  }
  function stepper(label, total, go) {
    count = total;
    pageTo = (n) => go(Math.max(1, Math.min(total, Math.trunc(n) || 1)));
    commands.back = () => pageTo(position - 1);
    commands.forward = () => pageTo(position + 1);
    draw(info, html`${tool("back", t("Previous"), "back")}<span>${label} <input class="vw-number" inputmode="numeric" aria-label="${label}" size="${String(total).length + 1}"> ${t("of {total}", { total })}</span>${tool("forward", t("Next"), "chevron")}`);
    const field = find(".vw-number");
    field.onchange = () => { const n = Number(field.value); field.blur(); pageTo(n); };
    current(1);
  }
  frame.addEventListener("click", guard((e) => {
    const btn = e.target.closest("[data-vw]");
    if (btn) return commands[btn.dataset.vw]?.(btn);
  }));
  frame.addEventListener("keydown", (e) => {
    let run;
    if (press?.(e)) run = () => {};
    else if (e.key === "Escape" && frame.classList.contains("wide")) run = wide;
    else if (e.target.matches(".vw-number") && e.key === "Enter") run = () => { e.target.blur(); focus(); };
    else if (!e.target.matches("input,textarea,select") && !e.altKey && !e.ctrlKey && !e.metaKey) {
      run = { ArrowRight: commands.forward, ArrowLeft: commands.back, "+": commands.in, "-": commands.out, "0": commands.fit }[e.key];
    }
    if (run) { e.preventDefault(); e.stopPropagation(); guard(run)(); }
  });

  function failed(error) {
    draw(body, notice({ tone: "error", title: t("Preview not available"), detail: error.message, href: fileUrl(entry), retry: retryable(error) }));
    const retry = find("[data-retry]");
    if (retry) retry.onclick = start;
  }
  async function start() {
    try {
      draw(body, waitingSheet(kind));
      if (kind === "image") {
        draw(body, html`<img class="vw-picture" alt="${entry.title}" src="${fileUrl(entry)}">`);
        const pic = body.firstChild;
        await pic.decode();
        draw(info, t("{width} × {height} pixels", { width: pic.naturalWidth, height: pic.naturalHeight }));
      } else {
        const model = await get("document");
        if (!host.isConnected || !host.hasAttribute("data-viewer")) return;
        const view = (kind === "pdf" ? pdf : office)({ entry, model, frame, body, info, tools, find, tool, get, image, commands, focus, stepper, current, pageTo: (n) => pageTo(n) });
        press = view?.press;
        refresh = view?.refresh;
        update();
      }
    } catch (error) { failed(error); }
  }
  function update() {
    refresh?.();
    if (pageTo && wanted?.file === entry.file) { pageTo(wanted.page); wanted = null; }
  }
  start();
  return update;
}
export function mountViewers(root) {
  for (const host of $$("[data-viewer]", root)) {
    if (mounted.has(host)) mounted.get(host)();
    else mounted.set(host, mount(host, item(host.dataset.viewer)));
  }
}

// A manual popover can sit above either a sheet or a modal dialog. Keep a
// click on its backdrop from reaching a control of that sheet.
document.addEventListener("click", (e) => {
  const wide = $(".viewer.wide");
  if (wide && !wide.contains(e.target) && !e.target.closest("dialog[open] .dlg")) {
    e.preventDefault();
    e.stopPropagation();
    $("[data-vw=wide]", wide).click();
  }
}, true);

export const linkCard = (i) => isWebSource(i) && html`<div class="link-card" data-link-card="${i.id}" data-key="web-${i.id}-${i.url}"></div>`;
const previews = new WeakMap();
export function mountLinkCards(root) {
  for (const card of $$("[data-link-card]", root)) {
    const i = item(card.dataset.linkCard);
    if (previews.get(card) === i) continue;
    previews.set(card, i);
    const article = i.body?.split(new RegExp(`^## (?:${Object.values(ARTICLE_HEADINGS).join("|")})\\s*$`, "m"))[1]?.trim();
    function show(content) {
      if (previews.get(card) !== i) return;
      draw(card, html`${content}${article && html`<button class="btn" type="button" data-link-read>${icon("document")} ${t("Read article")}</button>`}`);
      if (article) $("[data-link-read]", card).onclick = () => openDialog(html`<h2>${i.title}</h2><article class="reader-text md">${markdown(article)}</article><div class="actions"><button value="cancel" class="btn">${t("Close")}</button></div>`, true);
      const retry = $("[data-retry]", card);
      if (retry) retry.onclick = () => read(true);
    }
    const title = text => html`<a class="link-title" href="${i.url}" target="_blank" rel="noreferrer">${text || i.title}</a>`;
    async function read(refresh = false) {
      show(loading());
      try {
        const path = `/api/items/${i.id}/link`, page = await api("GET", path + (refresh ? "?refresh=1" : ""));
        if (page.error || page.blocked) throw new Error(serverText(page.error) || t("Page not reachable."));
        show(html`<div class="link-summary">${page.image && html`<div class="link-picture"><img src="${downloadUrl(path + "/image")}" alt="${page.imageAlt}"></div>`}
          <div>${title(page.title)}<p class="link-description">${page.description}</p></div></div>`);
      } catch (error) {
        show(notice({ tone: "error", title: t("No preview for {site}", { site: sourceDomain(i) }), detail: error.message, retry: true, href: i.url, label: t("Open page") }));
      }
    }
    if (fetchLinks) read();
    else show(html`<div class="link-summary">${title()}</div>`);
  }
}
