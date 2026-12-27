// Installing Astwerk from a browser. The desktop app is the ordinary way; a
// board that somebody opens in a browser can get a window of its own as well.
// Loaded with the page, because the browser makes its offer early and once.
import { $$, desktop, draw, html, openDialog, publicView, t } from "../core.js";

const alone = matchMedia("(display-mode: standalone)");
const installed = () => desktop || alone.matches || navigator.standalone === true;
let offer = null;

/** One instruction for this browser instead of a list for every platform. */
function steps() {
  const { userAgent: name, maxTouchPoints } = navigator;
  // iPadOS names itself a Mac; only the iPad has a touch screen.
  if (/iPhone|iPad|iPod/.test(name) || (/Macintosh/.test(name) && maxTouchPoints > 1)) return t("In Safari, tap Share, then Add to Home Screen.");
  if (/Android/.test(name)) return t("Open the browser menu and select “Install app” or “Add to home screen”.");
  if (/Firefox\//.test(name)) return t("If Firefox doesn’t offer installation on your device, open this address in Chrome or Edge, or bookmark it.");
  if (/Safari\//.test(name) && !/Chrome|Chromium|Edg/.test(name)) return t("In Safari, choose File, then Add to Dock.");
  return t("In Chrome or Edge, click on the installation icon in the address bar, or select “Install” in the menu.");
}
const controls = (open) => (installed() ? html`<p data-installed>${t("Astwerk already runs as an app.")}</p>` : offer ? html`<button class="btn" type="button" data-install>${t("Install Astwerk")}</button>`
  : html`<details data-install-help ${open && "open"}><summary>${t("Install as an app")}</summary><p data-install-steps>${steps()}</p><p>${t("You need a connection to the server to work.")}</p></details>`);
/** What this device and browser can do about it; `open` shows the instruction at once. */
export const installControls = (open = false) => html`<div data-install-box="${open}">${controls(open)}</div>`;
const refresh = () => { for (const box of $$("[data-install-box]")) draw(box, controls(box.dataset.installBox === "true")); };

/** Nothing is left to install inside an installed app. */
export const installable = () => !installed();
export const openInstall = () => openDialog(html`<h2>${t("Astwerk as an app")}</h2>
  <p>${t("Astwerk gets its own icon and window. No extra download is needed.")}</p>${installControls(true)}
  <div class="actions"><button class="btn" value="close">${t("Close")}</button></div>`);

if (!desktop && !publicView) {
  navigator.serviceWorker?.register("/sw.js").catch(() => { /* works without */ });
  addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); offer = event; refresh(); });
  addEventListener("appinstalled", () => { offer = null; refresh(); });
  alone.addEventListener("change", refresh);
  document.addEventListener("click", async ({ target }) => {
    if (!offer || !target.closest("[data-install]")) return;
    const asked = offer;
    offer = null;
    try { await asked.prompt(); } finally { refresh(); }
  });
}
