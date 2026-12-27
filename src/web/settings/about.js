// What this Astwerk is: its version, and the licences of it and of everything it brings along. The texts lie in the app, so
// they open without a network.
import { ACTIONS, api, guard, html, icon, openDialog, t } from "../core.js";

const SITE = "https://astwerk.app", outside = (href, label) => html`<a class="btn" href="${href}" target="_blank" rel="noopener">${icon("external", 14)} ${label}</a>`;
const button = (act, label) => html`<button type="button" class="btn" data-act="${act}">${label}</button>`;
const closing = () => html`<div class="actions"><button class="btn primary" value="close">${t("Close")}</button></div>`;
let about;

/** The last section of the settings. */
export async function aboutSection() {
  about = await api("GET", "/api/licenses").catch(() => null);
  if (!about) return "";
  return html`<section class="set-card" data-section="about"><h2 tabindex="-1">${t("About Astwerk")}</h2>
    <p class="set-lead">Astwerk ${about.version}<br>${t("Astwerk is free.")}</p>
    <div class="row-btns">${outside(SITE, "astwerk.app")}${about.license ? button("own-license", t("License")) : outside(`${SITE}/license`, t("License"))}${button("other-licenses", t("Licenses of the software used"))}</div></section>`;
}

const showOwn = () => openDialog(html`<h2 tabindex="-1" autofocus>${t("License")}${about.license.name && ` · ${about.license.name}`}</h2>
  <pre class="license" tabindex="0">${about.license.text}</pre>${closing()}`, true);

async function showOthers() {
  const { software } = await api("GET", "/api/licenses/software");
  await openDialog(html`<h2 tabindex="-1" autofocus>${t("Licenses of the software used")}</h2>
    <p>${t("Astwerk contains the software and fonts below. Open an entry to read its license.")}</p>
    <div class="licenses">${about.credits && html`<a href="/api/licenses/credits" target="_blank">Chromium, Node.js, FFmpeg ${icon("external", 13)}<small>${t("opens in its own window")}</small></a>`}${
      software.map(({ name, license, source, text }) => html`<details><summary>${name}<small>${license}</small></summary>
        <p><a href="${source}" target="_blank" rel="noopener">${source}</a></p><pre>${text}</pre></details>`)}</div>${closing()}`, true);
}
Object.assign(ACTIONS, { "own-license": guard(showOwn), "other-licenses": guard(showOthers) });
