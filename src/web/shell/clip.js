// Saving a page, a selection or a screenshot from outside. Any page can open
// such a link, so the person sees what would be saved and decides.
//
// The browser extension sends the page or a screenshot after its link, as a
// message inside this tab: its script and this page share the tab, and other
// websites cannot send a message with this origin.
import { S, projectLabel, $, api, createOnce, date, generation, domain, draw, fill, go, guard, html, topicPaths, language, markdown, openDialog, reload, scoped, stored, t, tc, toast } from "../core.js";
import { ARTICLE_HEADINGS, extractArticle } from "../core/article.js";
import { openItem } from "../parts.js";
import { prefix } from "../../shared/unicode.mjs";
import { FIRST_PROJECT } from "./add.js";

/** The kind, title and body of the entry a clip becomes. */
export function clipEntry({ url, title, text, comment = "" }) {
  const quote = url && text ? text.split("\n").map((line) => `> ${line}`).join("\n") : text;
  return { kind: url ? "source" : "note", title: title || prefix(text.split("\n")[0], 80) || domain(url), url: url || null, body: [quote, comment.trim()].filter(Boolean).join("\n\n") };
}

// ── What the extension sends ────────────────────────────────

/** nonce → its content, so a dialog that opens again still has it. */
const sent = new Map();
function contentOf(nonce, wait = 20_000) {
  if (!sent.has(nonce)) sent.set(nonce, new Promise((resolve) => {
    const done = (content) => { clearTimeout(timer); removeEventListener("message", listen); resolve(content); }, timer = setTimeout(done, wait, null);
    const listen = ({ source, origin, data }) => {
      if (source !== window || origin !== location.origin || data?.type !== "astwerk:handover" || data.nonce !== nonce) return;
      window.postMessage({ type: "astwerk:handover-received", nonce }, location.origin);
      done(data.payload);
    };
    addEventListener("message", listen);
  }));
  return sent.get(nonce);
}
const IMAGE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
/** Only the parts of the content that are what they claim to be. */
function checked({ comment, html: page, image } = {}) {
  const valid = !image || (typeof image === "string" && image.length <= 14_000_000 && IMAGE.test(image));
  const readable = !page || (typeof page === "string" && page.length <= 4_000_000);
  return { comment: typeof comment === "string" ? comment.trim() : "", page: readable && page, image: valid && image, missing: !valid || !readable };
}

/** Wait until the person can see the exact content they will be saving. */
function awaitContent({ handover, url }) {
  const box = $("#clip-extra"), comment = $("#clip-comment"), save = $("#dialog button[value=go]");
  let image = "", article = null;
  if (handover) {
    // Saving before the content is here would drop it without a word.
    save.disabled = true;
    fill(box, html`<p class="hint" role="status">${t("Waiting for the content from the extension. Saving is possible once it has arrived.")}</p>`);
    contentOf(handover).then((content) => {
      if (!box.isConnected) return;
      save.disabled = false;
      if (!content) return fill(box, html`<p class="hint" role="status">${t("Nothing arrived from the extension: a screenshot, article text or note is missing. Address and selection can still be saved.")}</p>`);
      const { comment: note, page, image: picture, missing } = checked(content);
      // A note typed while waiting stays; the one from the extension joins it.
      if (note && comment.value.trim() !== note) comment.value = [comment.value.trim(), note].filter(Boolean).join("\n\n");
      image = missing ? "" : picture;
      article = !image && page && url ? extractArticle(page, url) : null;
      fill(box, missing || article?.incomplete ? html`<p class="hint" role="alert">${t("Some content could not be read. Only the visible fields will be saved.")}</p>` : image ? html`<img src="${image}" alt="${t("Screenshot to be saved")}">`
        : article?.words ? html`<label><input type="checkbox" id="clip-article" checked> ${t("Save the readable text ({n} words) as a personal copy", { n: article.words })}</label><details><summary>${t("Show the text")}</summary><div>${markdown(article.markdown)}</div></details>`
          : html`${page && html`<p class="hint">${t("No readable article text was found on this page.")}</p>`}`);
    });
  }
  const at = date(Date.now());
  return (entry) => {
    if (image) return { ...entry, image };
    if (!article?.words || !$("#clip-article")?.checked) return entry;
    const copy = `## ${ARTICLE_HEADINGS[language()]}\n\n*${t("Personal copy from {domain}, retrieved {date}", { domain: domain(url), date: at })}*\n<${url}>\n\n${article.markdown}`;
    return { ...entry, body: [entry.body, copy].filter(Boolean).join("\n\n") };
  };
}

// ── The dialog ──────────────────────────────────────────────

const LAST = scoped("astwerk:clip-project");
export async function saveClip(clip) {
  const { url, title, comment, handover } = clip, first = !S.projects.length;
  const last = stored.read(LAST), seen = generation;
  const chosen = [last?.generation === seen && last?.id, S.data?.project.id].find((id) => S.projects.some((project) => project.id === id)) ?? S.projects[0]?.id;
  const text = title.length > 500 ? [title, clip.text].filter(Boolean).join("\n\n") : clip.text;
  let created, lookup = 0;
  const closed = openDialog(html`<h2>${url ? t("Save page") : t("Save shared text")}</h2>
    ${url && html`${url.length <= 2000 ? html`<p class="hint clip-url">${url}</p>`
      : html`<label class="field"><span>${t("Address")}</span><input id="clip-url" type="url" autocomplete="off" value="${url}"></label>`}
      <p class="clip-known" id="clip-known" role="status"></p>`}
    <label class="field"><span>${t("Title")}</span><input id="clip-title" required maxlength="500" autocomplete="off" value="${prefix(clipEntry(clip).title, 500)}"></label>
    <label class="field"><span>${url ? t("Selected text") : t("Text")}</span><textarea id="clip-text" rows="6">${text}</textarea></label>
    <label class="field"><span>${t("Own note")}</span><textarea id="clip-comment" rows="3">${comment}</textarea></label>
    <label class="field"><span>${t("Project")}</span><select id="clip-project">${first && html`<option value="">${FIRST_PROJECT()} ${t("(New)")}</option>`}${S.projects.map(({ id, name }) => html`<option value="${id}" ${id === chosen && "selected"}>${projectLabel({ id, name })}</option>`)}</select></label>
    <label class="field"><span>${t("File in")}</span><select id="clip-parent"><option value="">${t("Inbox (sort later)")}</option></select></label>
    <div id="clip-extra" class="clip-extra"></div>
    <div class="actions"><button value="cancel" formnovalidate class="btn">${t("Discard")}</button><button class="btn primary" value="go">${t("Save")}</button></div>`, true, async () => {
    const input = { url: $("#clip-url")?.value ?? url, title: $("#clip-title").value, text: $("#clip-text").value.trim(), comment: $("#clip-comment").value };
    const place = $("#clip-parent").value, parent = place === "auto" ? place : Number(place) || null;
    const fields = saver(clipEntry(input));
    created = await createOnce("POST", "/api/clips", {
      ...fields, parent, project: first ? null : Number(projects.value), ...(first && { first: FIRST_PROJECT() }),
    });
  });
  const projects = $("#clip-project"), saver = awaitContent({ handover, url });
  // The topics of the chosen project, and whether it already has this address.
  const look = guard(async () => {
    const id = projects.value, mine = ++lookup;
    draw($("#clip-parent"), html`<option value="">${t("Inbox (sort later)")}</option>`);
    const { items } = await api("GET", `/api/projects/${id}`);
    if (!projects.isConnected || mine !== lookup || projects.value !== id) return;
    const topics = topicPaths(items), known = url && items.find((entry) => entry.url === url);
    draw($("#clip-parent"), html`<option value="">${t("Inbox (sort later)")}</option><option value="auto">${t("Automatic filing")}</option>${topics.map((topic) => html`<option value="${topic.id}">${topic.path}</option>`)}`);
    if (url) $("#clip-known").textContent = known ? t("This address is already saved in “{title}”.", { title: known.title }) : "";
  });
  projects.addEventListener("change", look);
  if (!first) look();
  if (await closed !== "go") return;
  const { project } = created;
  if (generation !== seen) return;
  stored.write(LAST, { id: project, generation: seen });
  if (first) await go("tree", null, project);
  else if (S.data?.project.id === project) await reload();
  if (generation !== seen) return;
  toast(t("Saved in “{name}”", { name: S.projects.find(({ id }) => id === project)?.name ?? "#" + project }), "", { label: tc("feature", "Show"), run: guard(async () => {
    if (S.data?.project.id !== project) await go("tree", null, project);
    if (generation === seen) openItem(created.id);
  }) });
}
