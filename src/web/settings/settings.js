// Preferences belong to the browser. The rest describes this installation.
import { $, $$, ACTIONS, LANGUAGES, S, account, allProjects, api, ask, desktop, download as saveFile, downloadUrl, draw, guard, html, icon, language, lightChoice, loading, motionChoice, setLanguage, setLights, setMotion, stored, t, tc, toast } from "../core.js";
import { importFolder, importProject } from "../parts.js";
import { bookmarklet } from "../shell/handed.js";
import { installControls } from "../shell/install.js";
import { aboutSection } from "./about.js";
import { renderConnections } from "./connect.js";
import { backupPanel, backups, collection } from "./storage.js";
import { updatesSection } from "./updates.js";
export { archiveProject, unarchiveProject, trashProject } from "./storage.js";

const card = (name, title, symbol, content) => html`<section class="set-card" data-section="${name}"><h2 tabindex="-1">${icon(symbol, 17)} ${title}</h2>${content}</section>`;
function appearance() {
  const scheme = stored.get("astwerk:theme"), scope = desktop ? t("The choice applies to this computer.") : t("The choice applies to this browser.");
  const groups = [
    ["language", t("Language"), `${t("The language of menus, buttons and messages. Your projects, titles and texts are not translated.")} ${scope}`, language(), LANGUAGES],
    ["theme", t("Color scheme"), `${t("“Same as system” follows the light or dark setting of your computer.")} ${scope}`,
      ["dark", "light"].includes(scheme) ? scheme : "system", { system: t("Same as system"), light: t("Light"), dark: t("Dark") }],
    ["motion", t("Animations"), t("“Calm” and the system setting for reduced motion also stop the light flow."), motionChoice(), { live: t("Animated"), still: t("Calm") }, t("Mind map animations")],
    ["lights", t("Light flow"), t("In the overview, light travels from the mind map to the workspaces. Point at an area and its connection glows brighter."), lightChoice(), { on: t("On"), off: t("Off") }, t("Light flow between mind map and workspaces")],
  ];
  return card("appearance", t("Appearance"), "sparkle", html`<div class="set-lines">${groups.map(([name, label, tip, choice, values, group = label]) => html`
    <div class="set-line"><div><h3>${label}</h3><p class="set-note">${tip}</p></div><div class="seg" role="radiogroup" aria-label="${group}">
    ${Object.entries(values).map(([key, text]) => html`<button type="button" role="radio" data-act="set-${name}" data-choice="${key}"
      aria-checked="${key === choice}" class="${key === choice && "on"}" tabindex="${key === choice ? 0 : -1}">${text}</button>`)}</div></div>`)}</div>`);
}

const download = (path, label, small = false) => html`<a class="btn ${small && "small"}" download href="${downloadUrl("/api/" + path)}">${icon("download", 14)} ${label}</a>`;
const choose = (key, accept, label) => html`<button type="button" class="btn" data-act="choose-import" data-format="${key}">${icon("upload", 15)} ${label}</button><input id="import-${key}" type="file" accept="${accept}" hidden>`;
function exchange(info, saved) {
  const projects = allProjects();
  return card("export", t("Export and import"), "download", html`<p class="set-lead">${t("Choose Astwerk JSON to reopen a project in Astwerk, or Markdown to read it in another app. Download the history separately.")}</p>
    ${backupPanel(saved)}
    <div class="data-rows">${projects.map(({ id, name, versions, archived }) => {
      const file = (suffix, label) => download(`projects/${id}/${suffix}`, label, true);
      return html`<div class="data-row" role="group" data-key="p${id}" aria-label="${name}"><span>${name}${archived && html`<small>${tc("feature", "Archived")}</small>`}${versions > 0 && html`<small>${versions} ${t("Versions")}</small>`}</span>
        <span class="row-btns">${file("export/markdown", t("Markdown folder (ZIP)"))}${file("export", "Astwerk JSON")}${file("history/export", t("Version history (JSON)"))}</span></div>`;
    })}</div>
    <div class="row-btns">${projects.length > 0 && download("export/markdown", t("Export all projects (ZIP)"))}
      ${choose("project", ".json", t("Import project (.astwerk.json)"))}${choose("vault", ".zip", t("Import Markdown folder (.zip)"))}</div>
    <p class="set-note">${t("Open the exported folder in any editor or as an Obsidian vault. To import, compress a Markdown folder or vault as a ZIP file. Astwerk creates a new project and leaves existing projects unchanged.")}</p>
    <p class="set-note">${t("The export contains all entries, the structure and all files.")} ${!account && info.data && html`${t("Your local data is stored in")} <code>${info.data}</code>.`}</p>
    <p class="set-note">${t("Astwerk saves a version of the project after every change. The version history contains all versions as JSON with a change index (without file contents and without the scratchpad).")}</p>`);
}

// Only people with saved copies from older versions see this recovery path.
function legacyCopies(list) {
  if (!list) return html`<p role="alert">${t("Couldn’t load saved copies.")} <button class="link" data-act="page" data-page="settings">${t("Try again")}</button></p>`;
  if (!list.length) return "";
  return card("legacy-copies", t("Saved copies from older versions"), "download", html`<div class="data-rows">${list.map(({ id, name, revision, kind }) =>
    html`<div class="data-row"><span><b>${name}</b><small>${kind === "document" ? t("Document") : t("Project")}</small></span>
      <span class="row-btns"><button class="btn small" data-act="legacy-export" data-id="${id}">${t("Download JSON")}</button>
        <button class="btn small danger" data-act="legacy-delete" data-id="${id}" data-revision="${revision}" data-name="${name}">${t("Delete")}</button></span></div>`)}</div>`);
}
const clip = () => card("clipper", t("Save web pages"), "external", html`<p class="set-lead">${t("Drag the button to your bookmarks bar. Click it to send the current address, title and selected text to Astwerk. You can review everything before saving.")}</p>
  <div class="row-btns"><a class="btn" id="clip-mark" href="${bookmarklet(location.origin)}" draggable="true">${t("Save in Astwerk")}</a></div>
  <p class="set-note">${t("After you install Astwerk on Android, it appears in the Share menu.")}</p>`);

let request = 0;
export async function render(view) {
  const ticket = ++request;
  if (S.view === "integrations") return renderConnections(view);
  if (S.view !== "settings") return collection(view, S.view === "trash");
  if (!$(".preferences", view)) draw(view, loading());
  const [info, saved, templates, updates, about] = await Promise.all([
    api("GET", "/api/info").catch(() => ({})), !account && backups(), api("GET", "/api/templates").catch(() => null), !account && updatesSection(), !account && aboutSection(),
  ]);
  if (request !== ticket || S.view !== "settings") return;
  draw(view, html`<div class="settings preferences"><header class="page-head"><h1>${t("Settings")}</h1>
    <p>${account ? t("This server stores your projects and files. Its operator can read them.") : t("Your data is stored locally on this computer.")}</p>
    <nav class="set-index" aria-label="${t("Settings")}"><button class="link" data-act="settings-section" data-target="export">${t("Export and import")}</button>
      ${about && html`<button class="link" data-act="settings-section" data-target="about">${t("About Astwerk")}</button>`}<button class="link" data-act="help">${t("Help")}</button></nav></header>
    ${appearance()}${updates}${exchange(info, saved)}${!desktop && card("install", t("Astwerk as an app"), "dashboard", installControls())}
    ${legacyCopies(templates)}
    ${!desktop && clip()}${about}</div>`);
  for (const [key, read] of [["vault", importFolder], ["project", importProject]]) {
    const field = $(`#import-${key}`, view);
    field.onchange = guard(() => { const [file] = field.files; field.value = ""; if (file) return read(file); });
  }
  const link = $("#clip-mark", view);
  if (link) link.onclick = e => { e.preventDefault(); toast(t("Drag this button to your bookmarks bar.")); };
}

const select = apply => el => {
  apply(el.dataset.choice);
  for (const button of $$("button", el.parentElement)) {
    button.setAttribute("aria-checked", String(button === el));
    button.classList.toggle("on", button === el);
    button.tabIndex = button === el ? 0 : -1;
  }
};
Object.assign(ACTIONS, {
  "legacy-export": guard(async ({ dataset: { id } }) => {
    const data = await api("GET", `/api/templates/${id}`);
    saveFile(`Astwerk-${id}.json`, JSON.stringify(data, null, 2), "application/json");
  }),
  "legacy-delete": guard(async ({ dataset: { id, revision, name } }) => {
    if (!await ask(t("Delete saved copy?"), html`<p>${t("“{name}” is deleted permanently. Projects and documents created from it stay as they are.", { name })}</p>`, t("Delete"), { danger: true })) return;
    try { await api("DELETE", `/api/templates/${id}?expected_revision=${revision}`); }
    finally { if (S.view === "settings") await render($("#view")); }
  }),
  "set-language": guard(el => setLanguage(el.dataset.choice)),
  "set-motion": select(setMotion), "set-lights": select(setLights),
  "set-theme": select(choice => { stored.set("astwerk:theme", choice); document.dispatchEvent(new Event("astwerk:theme")); }),
  "settings-section": el => {
    const heading = $(`.preferences [data-section="${el.dataset.target}"] h2`);
    el.closest("dialog")?.close();
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView();
  },
  "choose-import": el => $(`#import-${el.dataset.format}`).click(),
});
