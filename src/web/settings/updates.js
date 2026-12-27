// Updates of the installed app: which version runs, what a new one brings and
// putting it in place. A build that has nobody to ask shows nothing of this.
import { $, ACTIONS, ago, api, ask, date, draw, formatNumber, guard, html, language, markdown, msg, serverText, stored, t, toast } from "../core.js";

const TOLD = "astwerk:update-told", HOUR = 3_600_000, downloadPage = () => `https://astwerk.app/${language() === "de" ? "de/" : ""}download/`;
const MODES = [["auto", msg("Automatic")], ["notify", msg("Only tell me")], ["off", msg("Off")]], BUSY = ["checking", "downloading", "installing"];
let state = null, timer;

const mebibytes = (bytes) => t("{n} MiB", { n: formatNumber(bytes / 1_048_576, { maximumFractionDigits: 0 }) });
const notes = ({ notes: all }) => all[language()] ?? all.en, checked = () => (state.checked ? t("Last checked {when}", { when: ago(state.checked) }) : t("Not checked yet"));
const button = (act, label, primary = false) => html`<button type="button" class="btn small ${primary && "primary"}" data-act="${act}">${label}</button>`;
/** Whether this installation can put the new version in its own place. */
const direct = () => state.replaces && state.release.size !== null;

/** What the state means: { tone, label, detail, buttons }. */
function describe() {
  const { state: at, release, mode, error, progress } = state, version = { version: release?.version }, problem = error && serverText(error);
  switch (at) {
    case "checking": return { label: t("Looking for a new version …") };
    case "current": return { tone: "ok", label: t("This is the newest version"), detail: checked(), buttons: button("update-check", t("Check now")) };
    case "available": return { tone: "warn", label: t("Version {version} is available", version), detail: problem,
      buttons: direct() ? button("update-download", t("Download ({size})", { size: mebibytes(release.size) }), true) : html`<a class="btn small primary" href="${downloadPage()}" target="_blank" rel="noopener">${t("Get it from the website")}</a>` };
    case "downloading": return { tone: "warn", label: t("Version {version} is being downloaded", version), detail: progress && html`<progress max="${progress.total}" value="${progress.done}"></progress> ${t("{done} of {total}", { done: mebibytes(progress.done), total: mebibytes(progress.total) })}` };
    case "ready": return { tone: "ok", label: t("Version {version} is ready", version), detail: problem || (mode === "auto" && t("It is put in place when you close Astwerk.")), buttons: button("update-install", t("Restart and install"), true) };
    case "installing": return { tone: "warn", label: t("Version {version} is being installed", version) };
    case "installed": return { tone: "ok", label: t("Version {version} is installed", version), detail: t("Astwerk starts again.") };
    case "offline": return { label: t("No connection to the update address"), detail: [problem, t("Astwerk works without it.")].filter(Boolean).join(" "), buttons: button("update-check", t("Try again")) };
    case "rejected": case "failed": return { tone: "warn", label: at === "failed" ? t("The update did not work") : t("The update was refused"), detail: problem, buttons: button("update-check", t("Try again")) };
  }
  return { label: checked(), buttons: button("update-check", t("Check now")) };
}
function content() {
  const { version, mode, release } = state, { tone = "", label, detail, buttons } = describe();
  return html`<h2 tabindex="-1">${t("Updates")}</h2><p class="set-lead">${t("Astwerk {version} is running.", { version })}</p>
    <div class="update" data-state="${state.state}" role="status"><p class="app-state ${tone}"><span class="dot"></span><span>${label}</span></p>${detail && html`<p class="app-detail">${detail}</p>`}${buttons && html`<div class="row-btns">${buttons}</div>`}</div>
    ${release && notes(release) && html`<details class="manual"><summary>${t("What’s new in {version}", release)}${release.released && ` · ${date(release.released)}`}</summary><div class="md">${markdown(notes(release))}</div></details>`}
    <div class="set-line"><div><h3>${t("New versions")}</h3><p class="set-note">${t("“Automatic” downloads a new version and puts it in place when you close Astwerk.")}</p></div>
      <div class="seg" role="radiogroup" aria-label="${t("New versions")}">${MODES.map(([key, name]) => html`<button type="button" role="radio" aria-checked="${mode === key}" tabindex="${mode === key ? 0 : -1}" class="${mode === key && "on"}" data-act="set-updates" data-choice="${key}">${t(name)}</button>`)}</div></div>
    <p class="set-note">${t("About once a day, Astwerk reads a small file on astwerk.app. The request says nothing about you, this computer or your projects. Only packages that carry Astwerk’s signature are installed.")}</p>`;
}

/** Shows a new state, and goes on asking while something is under way. */
function take(next) {
  state = next;
  const section = $("[data-section=updates]");
  if (section) draw(section, content());
  clearTimeout(timer);
  if (BUSY.includes(state.state)) timer = setTimeout(guard(() => call("GET")), 600);
}
const call = async (method, path = "", body) => take(await api(method, `/api/updates${path}`, body));
/** Checking and installing answer only when they are done; meanwhile the page already says so. */
const start = (path, meanwhile) => guard(async () => {
  const before = state;
  take({ ...state, state: meanwhile, error: null });
  clearTimeout(timer);
  try { await call("POST", path); } catch (error) { take(before); throw error; }
});

/** The section of the settings; nothing where this Astwerk does not renew itself. */
export async function updatesSection() {
  const now = await api("GET", "/api/updates").catch(() => null);
  if (!now || now.state === "unavailable") return "";
  take(now);
  return html`<section class="set-card" data-section="updates">${content()}</section>`;
}

/** Says once per version that it is there: with "auto" when it only has to be installed, else when it can be fetched. */
export function watchUpdates() {
  async function look() {
    const now = await api("GET", "/api/updates").catch(() => null);
    if (now?.state === "unavailable") return clearInterval(again);
    if (!now?.release || stored.get(TOLD) === now.release.version || now.state !== { auto: now.replaces ? "ready" : "available", notify: "available" }[now.mode]) return;
    take(now);
    stored.set(TOLD, now.release.version);
    const name = t("Astwerk {version}", now.release), ready = now.state === "ready";
    toast(ready ? t("{name} is ready to install", { name }) : t("{name} is available", { name }), "", { label: t("What’s new?"), run: async () => {
      const label = ready ? t("Restart and install") : direct() ? t("Download ({size})", { size: mebibytes(now.release.size) }) : t("Get it from the website");
      if (!await ask(name, html`<div class="md">${markdown(notes(now.release) || t("This version brings corrections."))}</div>`, label, { cancel: t("Later") })) return;
      if (ready) ACTIONS["update-install"](); else if (direct()) ACTIONS["update-download"](); else open(downloadPage(), "_blank", "noopener");
    } });
  }
  const again = setInterval(look, HOUR);
  look();
}

Object.assign(ACTIONS, {
  "update-check": start("/check", "checking"), "update-install": start("/install", "installing"),
  "update-download": guard(() => call("POST", "/download")),
  "set-updates": guard(({ dataset: { choice } }) => call("PATCH", "", { mode: choice })),
});
