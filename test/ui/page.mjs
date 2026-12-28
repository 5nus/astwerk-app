// A page of a fresh Astwerk for the tests of the interface:
//   const { page, call, open, project } = await astwerk(t);
// `call` speaks to the server directly, `open("dashboard")` goes to a view of
// the project. ASTWERK_TEST_BROWSER names another browser than Chromium.
import assert from "node:assert/strict";
import { after } from "node:test";
import * as playwright from "playwright-core";
import { projectWith, startInstance } from "../../tools/instance.mjs";

const name = process.env.ASTWERK_TEST_BROWSER ?? "chromium";
let running;
const browser = () => (running ??= playwright[name].launch({ executablePath: process.env[name.toUpperCase()] }));
// A launch failure already failed the test. Only close a running browser.
after(() => running?.then((instance) => instance.close(), () => {}));

/** A project about a garden, with a topic for each of its parts. */
export const garden = (app, name = "Garden") => projectWith(app, name, ["Beds and vegetables", "Trees and hedges", "Irrigation", "Paths and fence", "Garden shed"]);

/** `start`: nothing is there yet and the first steps are kept, which are otherwise put away. `quiet`: errors the test expects on the page. */
export async function astwerk(t, { relay, phone = false, language = "en", start = false, quiet = null, context: more = {} } = {}) {
  const app = await startInstance(process.cwd(), { relay }), errors = [];
  let context;
  t.after(async () => {
    try { await context?.close(); }
    finally { await app.stop(); }
    assert.deepEqual(errors, [], "the page reports no errors");
  });
  context = await (await browser()).newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, reducedMotion: "reduce", locale: "en-US", timezoneId: "Europe/Berlin", ...more });
  await context.addInitScript(([language, start]) => { try { localStorage.setItem("astwerk:lang", language); if (!start) localStorage.setItem("astwerk:start", '{"status":"done"}'); } catch { /* an opaque page */ } }, [language, start]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => { if (!quiet?.test(error.message)) errors.push(error.message); });
  const call = async (method, url, body) => { const answer = await app.call(method, url, body); assert.equal(answer.status, 200, `${method} ${url}: ${JSON.stringify(answer.body).slice(0, 300)}`); return answer.body; };
  const project = start ? undefined : await garden(app);
  const open = async (view = "tree", id = project) => { await page.goto(`${app.base}/#/p/${id}/${view}`); await page.locator("#view > *:not(.waiting)").first().waitFor(); };
  const items = async (id = project) => (await call("GET", `/api/projects/${id}`)).items;
  return { app, base: app.base, context, page, call, project, open, items };
}
/** Asks until something is true, for what happens in the background. */
export async function until(check, message = "in time") {
  for (const end = Date.now() + 8000; Date.now() < end; await new Promise((next) => setTimeout(next, 40))) if (await check()) return;
  assert.fail(`not ${message}`);
}
