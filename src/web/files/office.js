// Render only the document model. Images come from the attachment through
// the local preview route. A formula is shown as text and never evaluated.
import { $, $$, downloadUrl, draw, guard, html, icon, safeUrl, t, tn } from "../core.js";

function word(run, image, width) {
  if (run.image) return html`<img loading="lazy" src="${image("part=" + encodeURIComponent(run.image))}" alt="${run.alt}">`;
  let text = run.text;
  if (run.bold) text = html`<strong>${text}</strong>`;
  if (run.italic) text = html`<em>${text}</em>`;
  if (run.underline) text = html`<u>${text}</u>`;
  if (run.strike) text = html`<s>${text}</s>`;
  if (run.superscript) text = html`<sup>${text}</sup>`;
  if (run.subscript) text = html`<sub>${text}</sub>`;
  if (run.size && width) text = html`<span style="font-size:${100 * run.size / width}cqw">${text}</span>`;
  const url = run.href && safeUrl(run.href);
  return url ? html`<a href="${url}" target="_blank" rel="noreferrer">${text}</a>` : text;
}

function documentView({ body, info, model, image, commands, get }) {
  const block = ({ type, level, runs, list, rows, align }) => {
    if (type === "pageBreak") return html`<hr>`;
    if (type === "table") return html`<table>${rows.map((row) => html`<tr>${row.map((cell) => html`<td rowspan="${cell.rowSpan ?? 1}" colspan="${cell.colSpan ?? 1}">${cell.blocks.map(block)}</td>`)}</tr>`)}</table>`;
    const words = runs.map((run) => word(run, image));
    return level ? html`<div role="heading" aria-level="${level}">${words}</div>` : html`<p data-align="${align}">${list && "• "}${words}</p>`;
  };
  draw(info, t("Document"));
  draw(body, html`${model.truncated && html`<p role="status">${t("Some content is only available in the original file.")}</p>`}<div class="vw-paper"></div><div class="vw-end"></div>`);
  function append({ blocks, blockCount, nextOffset }) {
    $(".vw-paper", body).insertAdjacentHTML("beforeend", html`${blocks.map(block)}`);
    draw($(".vw-end", body), nextOffset == null ? "" : html`<button type="button" class="btn" data-vw="more">${tn(blockCount - nextOffset, "{n} paragraph left", "{n} paragraphs left")}</button>`);
    commands.more = async (button) => {
      button.disabled = true;
      try { append(await get(`document?offset=${nextOffset}`)); }
      finally { button.disabled = false; }
    };
  }
  append(model);
}

function slides({ body, model, image, tools, tool, get, commands, stepper, current, pageTo, focus }) {
  const { width, height, slideCount } = model, cache = new Map(), pending = new Map();
  let active = 1, overview = false;
  function remember({ slides }) { for (const slide of slides) cache.set(slide.number, slide); }
  remember(model);
  function fetchSlide(n) {
    if (cache.has(n)) return;
    const offset = Math.floor((n - 1) / model.limit) * model.limit;
    if (!pending.has(offset)) pending.set(offset, get(`document?offset=${offset}`).then(remember).finally(() => pending.delete(offset)));
    return pending.get(offset);
  }
  function shape(s) {
    const place = s.x == null ? "" : `position:absolute;left:${100 * s.x / width}%;top:${100 * s.y / height}%;width:${100 * s.width / width}%;height:${100 * s.height / height}%`;
    if (s.image) return html`<img loading="lazy" class="vw-shape" style="${place}" alt="${s.alt}" src="${image("part=" + encodeURIComponent(s.image))}">`;
    if (s.rows) return html`<table class="vw-shape" style="${place}">${s.rows.map((row) => html`<tr>${row.map((cell) => html`<td>${cell}</td>`)}</tr>`)}</table>`;
    return html`<div class="vw-shape vw-text" style="${place}">${s.paragraphs?.map((p) => html`<div>${p.bullet && "• "}${p.runs.map((r) => word(r, image, width))}</div>`) ?? t("See original")}</div>`;
  }
  const picture = (slide) => html`<div class="vw-slide" style="aspect-ratio:${width} / ${height}">${slide.shapes.map(shape)}</div>`;
  const show = guard(async (n) => {
    active = n;
    overview = false;
    current(n);
    await fetchSlide(n);
    if (active !== n || overview) return;
    const slide = cache.get(n);
    draw(body, html`<div class="vw-slide-wrap">${picture(slide)}${slide.notes && html`<div class="vw-notes">${slide.notes}</div>`}</div>`);
  });
  commands.overview = async () => {
    if (overview) return show(active);
    overview = true;
    draw(body, html`<div class="vw-grid">${Array.from({ length: slideCount }, (_, at) => html`<button type="button" class="vw-tile" data-vw="slide" data-slide="${at + 1}"><div data-tile="${at + 1}"></div>${at + 1}</button>`)}</div>`);
    for (const tile of $$("[data-tile]", body)) {
      const n = Number(tile.dataset.tile);
      if (!cache.has(n)) await fetchSlide(n);
      if (!tile.isConnected) break;
      draw(tile, picture(cache.get(n)));
    }
  };
  commands.slide = (btn) => { focus(); pageTo(Number(btn.dataset.slide)); };
  draw(tools, tool("overview", t("Slide overview"), "dashboard"));
  if (!slideCount) return draw(body, t("No slides"));
  stepper(t("Slide"), slideCount, show);
  show(1);
}

const column = (name) => [...name].reduce((n, c) => 26 * n + c.charCodeAt(0) - 64, 0) - 1;
const letters = (n) => (n >= 26 ? letters(Math.floor(n / 26) - 1) : "") + String.fromCharCode(65 + n % 26);
function grid({ sheet: { rows, columnCount, merges }, header }) {
  const columns = Array.from({ length: columnCount }, (_, n) => n), spans = new Map(), until = [];
  for (const range of merges) {
    const parts = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
    if (!parts) continue;
    const [, from, first, to, last] = parts, col = column(from);
    spans.set(`${first}/${col}`, { width: Math.min(columnCount, column(to) + 1) - col, end: Number(last) });
  }
  function line({ row, cells }, at) {
    const values = new Map(cells.map((cell) => [cell.col, cell]));
    return html`<tr data-line="${row - 1}"><th>${row}</th>${columns.map((col) => {
      if (until[col] >= row) return false;
      const span = spans.get(`${row}/${col}`), cell = values.get(col);
      let height = 1;
      if (span) {
        while (rows[at + height]?.row <= span.end) height++;
        for (let k = 0; k < span.width; k++) until[col + k] = span.end;
      }
      return html`<td data-type="${cell?.type}" title="${cell?.formula}" ${span && html`colspan="${span.width}" rowspan="${height}"`}>${cell?.value ?? cell?.formula}</td>`;
    })}</tr>`;
  }
  return html`<table class="vw-sheet"><thead><tr data-line="0"><th></th>${columns.map((n) => html`<th class="vw-name">${header?.[n] ?? letters(n)}</th>`)}</tr></thead><tbody>${rows.map(line)}</tbody></table>`;
}

function sheets({ model, entry, info, body, tools, tool, find, commands, get }) {
  const tabs = find(".vw-extra"), places = new Map();
  let request = 0;
  function show(data) {
    const { sheet: { index = 0, offset, nextOffset, rowCount }, sheets } = data;
    const history = places.get(index) ?? [0];
    places.set(index, history);
    const visit = guard(async (sheet, path) => {
      const ticket = ++request;
      const result = await get(`document?sheet=${sheet}&offset=${path.at(-1)}`);
      if (ticket !== request) return;
      places.set(sheet, path);
      show(result);
    });
    draw(info, html`${tool("rows-back", t("Previous rows"), "back", !offset)}
      ${t("Rows {from}–{to} of {total}", { from: rowCount ? offset + 1 : 0, to: nextOffset ?? rowCount, total: rowCount })}
      ${tool("rows-on", t("Next rows"), "chevron", nextOffset == null)}`);
    draw(body, html`${(data.truncated || data.sheet.truncatedColumns) && html`<p role="status">${t("Some rows or columns are only available in the original file.")}</p>`}${grid(data)}`);
    body.scrollTop = body.scrollLeft = 0;
    commands["rows-back"] = () => visit(index, history.slice(0, -1));
    commands["rows-on"] = () => visit(index, [...history, nextOffset]);
    if (sheets) {
      draw(tools, html`<a class="vw-tool vw-csv" href="${downloadUrl(`/api/items/${entry.id}/sheet.csv?sheet=${index}`)}" title="${t("Save sheet as CSV")}" download>CSV</a>`);
      draw(tabs, html`<nav role="tablist" class="vw-sheets">${sheets.map((sheet) => html`<button type="button" role="tab" data-vw="tab" data-sheet="${sheet.index}" aria-selected="${sheet.index === index}" tabindex="${sheet.index === index ? 0 : -1}">${sheet.name}</button>`)}</nav>`);
      commands.tab = (tab) => { const n = Number(tab.dataset.sheet); tab.focus(); return visit(n, places.get(n) ?? [0]); };
    }
  }
  show(model);
  return { press({ target, key }) {
    if (!target.matches("[role=tab]") || !["ArrowLeft", "ArrowRight"].includes(key)) return;
    const all = $$("[role=tab]", tabs);
    all.at((all.indexOf(target) + (key === "ArrowRight" ? 1 : -1)) % all.length).click();
    return true;
  } };
}

export const office = (view) => ({ docx: documentView, pptx: slides, table: sheets, xlsx: sheets })[view.model.kind](view);
