// The project assistant as the person sees it: choosing, testing and switching on, the way to the note at the map,
// and an app that asks to become it. The programs of ChatGPT and Claude are stand-ins (test/ai-program.mjs).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { aiPrograms, finding } from "../ai-program.mjs";
import { astwerk, until } from "./page.mjs";

async function assistant(t, options) {
  // WebKit does not let a test answer in the place of the server once a service worker stands between them.
  const own = await astwerk(t, { context: { serviceWorkers: "block" }, ...options }), { page, app, call, project } = own, programs = aiPrograms(path.join(app.dir, "app-konfiguration")), card = page.locator("[data-section=assistant]");
  const button = (name) => card.getByRole("button", { name, exact: true }), field = (name) => card.locator(`[name=${name}]`), choice = { provider: "codex", mode: "chatbot", model: "model-large", read: true };
  return { ...own, programs, card, button, field, choice,
    show: async () => { await page.goto(`${app.base}/#/integrations`); await card.locator(".assistant-controls:enabled").waitFor(); },
    on: async (projects = [project]) => { await call("POST", "/api/assistant/test", choice); await call("PUT", "/api/assistant", { enabled: true, ...choice, projects }); },
    status: () => call("GET", "/api/assistant"), hint: (text) => card.locator("[data-hint]", { hasText: text }).waitFor(), said: (text) => page.locator("#toast.show", { hasText: text }).waitFor(),
    /** What Codex or Claude Code leaves when somebody asks it to become the assistant. */
    request(provider, project = "") {
      const db = new DatabaseSync(path.join(app.dir, "astwerk.db"));
      try { db.prepare("INSERT INTO assistant_requests (provider, id, project, model, mode, expires) VALUES (?, ?, ?, '', 'agent', ?)").run(provider, randomUUID(), project, Date.now() + 600_000); } finally { db.close(); }
    } };
}

for (const provider of ["codex", "claude"]) test(`one ${provider} subscription test without project access, then opt in`, async t => {
  const { page, open, call, card, button, field, programs, status, project, said } = await assistant(t);
  await open("dashboard");
  await page.locator(".dash").waitFor();
  await page.evaluate(() => {
    window.clicks = 0;
    document.addEventListener("click", e => { if (e.isTrusted) window.clicks++; }, true);
  });
  const start = performance.now();
  await page.locator('#side [data-page="integrations"]').click();
  await card.locator(`[data-subscription="${provider}"]`).click();
  await card.locator("[data-subscription-result]").waitFor();
  const elapsed = Math.round(performance.now() - start), clicks = await page.evaluate(() => window.clicks);
  t.diagnostic(`${provider} · subscription · ${clicks} clicks · ${elapsed} ms · response simulated`);
  assert.equal(clicks, 2);
  const probes = programs.calls("probe");
  assert.deepEqual(probes.map(p => p.name), [provider]);
  assert.doesNotMatch(probes[0].input, /Garden/);
  assert.equal(programs.calls("question").length, 0);
  assert.equal((await status()).enabled, false);
  assert.deepEqual((await call("GET", "/api/connect")).grants, []);
  await field("enabled").check();
  assert.equal(await field("read").isChecked(), false);
  assert.equal(await field("provider").inputValue(), provider);
  await card.getByLabel("Garden").check();
  await field("read").check();
  await button("Save").click();
  await said("Project assistant saved");
  const saved = await status();
  assert.deepEqual([saved.provider, saved.enabled, saved.projects], [provider, true, [project]]);
  assert.equal(programs.calls("probe").length, 1);
});

test("the subscription test reports a missing login and a wrong reply, then allows a retry", async t => {
  const { show, card, programs, status } = await assistant(t, { phone: true });
  programs.set({ login: false });
  await show();
  const test = card.locator("[data-subscription=claude]"), error = card.locator(".assistant-error[role=status]");
  await test.tap();
  await error.filter({ hasText: /sign in/i }).waitFor();
  assert.equal(programs.calls("probe").length, 0);
  programs.set({ login: true, probe: false });
  await test.tap();
  await error.waitFor();
  assert.equal(await card.locator("[data-subscription-result]").count(), 0);
  programs.set({ probe: true });
  await test.tap();
  await card.locator("[data-subscription-result]").waitFor();
  assert.equal((await status()).enabled, false);
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
});

test("on a phone the data notice opens without granting access or running a test", async t => {
  const { card, field, button, show, status, programs } = await assistant(t, { phone: true });
  await show();
  await field("enabled").check();
  await card.getByText("Subscription sign-in found.").waitFor();
  const scope = card.locator(".assistant-scope"), hint = scope.locator("summary"), detail = scope.locator("p");
  assert.equal(await field("read").getAttribute("aria-describedby"), await detail.getAttribute("id"));
  const calls = programs.calls().length;
  await hint.tap();
  await detail.waitFor();
  assert.match(await detail.innerText(), /up to two new or changed files[^]*The scratchpad and other projects are excluded/);
  assert.ok(await scope.evaluate(el => el.scrollWidth <= el.clientWidth));
  await hint.tap();
  await detail.waitFor({ state: "hidden" });
  assert.equal(await field("read").isChecked(), false);
  assert.ok(await button("Test connection").isDisabled());
  assert.equal(programs.calls().length, calls);
  assert.equal((await status()).enabled, false);
});

test("the data notice respects both ways to reduce motion", async t => {
  const { page, app, card, field, show } = await assistant(t);
  const scope = card.locator(".assistant-scope");
  async function check(calm) {
    await show();
    await field("enabled").check();
    for (const open of [true, false]) {
      await scope.locator("summary").press("Enter");
      const state = await scope.evaluate(el => {
        const time = getComputedStyle(el, "::details-content").transitionDuration;
        return { open: el.open, animated: time.split(",").some(s => parseFloat(s) > .001) };
      });
      assert.equal(state.open, open);
      if (calm) assert.equal(state.animated, false, "details must honor reduced motion");
      else if (await page.evaluate(() => CSS.supports("selector(::details-content)"))) assert.equal(state.animated, true);
    }
  }
  await check(true);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const choice of ["still", "live"]) {
    await page.goto(app.base + "/#/settings");
    await page.locator(`[data-act=set-motion][data-choice=${choice}]`).click();
    await check(choice === "still");
  }
});

test("from the settings to the note at the map", async (t) => {
  const { page, card, button, field, programs, show, hint, said, status, open, items, call, project } = await assistant(t);
  await show();
  assert.equal(await card.locator("[data-state]").innerText(), "Off");
  assert.equal(programs.calls().length, 0, "nothing is started before somebody wants it");
  await field("enabled").check();
  assert.equal(await field("ideas").isChecked(), false);
  await card.getByText("Subscription sign-in found.").waitFor();
  assert.deepEqual([await field("provider").inputValue(), await field("model").inputValue()], ["codex", "Codex-Standard"]);
  const scope = card.locator(".assistant-scope");
  assert.match(await card.innerText(), /excerpts of the chosen projects to OpenAI[^]*assistant only leaves margin notes/);
  assert.equal(await scope.locator("p").isVisible(), false);
  await scope.locator("summary").press("Enter");
  await scope.locator("p").waitFor();
  assert.match(await card.innerText(), /excerpts of the chosen projects to OpenAI[^]*The scratchpad and other projects are excluded/);
  await hint("Choose at least one project.");
  await card.getByLabel("Garden").check();
  await hint("Allow reading first.");
  assert.ok(await scope.locator("p").isVisible(), "choosing a project leaves the data notice open");
  assert.ok(await button("Test connection").isDisabled());
  await field("read").check();
  await hint("Test the connection first.");
  assert.ok(await button("Save").isDisabled());
  await button("Test connection").click();
  await card.getByText(/Tested on/).waitFor();
  await field("model").selectOption({ label: "Model Large" });
  await hint("Test the connection first.");
  await field("mode").selectOption("agent");
  await field("ideas").check();
  await button("Test connection").click();
  await card.getByText(/Tested on/).waitFor();
  await button("Save").click();
  await said("Project assistant saved");
  assert.equal(await card.locator("[data-state]").innerText(), "On · Agent · ChatGPT subscription (Codex) · model-large · Nothing looked at yet");
  assert.deepEqual((({ enabled, provider, mode, model, read, projects }) => [enabled, provider, mode, model, read, projects])(await status()), [true, "codex", "agent", "model-large", true, [project]]);

  // It looks once when the project is opened. Its pen belongs on the affected branch.
  const topic = (await items()).find(({ title }) => title === "Irrigation").id;
  const evidence = "The irrigation pipe failed the pressure test.", action = "Check the irrigation pipe.";
  const entry = await call("POST", `/api/projects/${project}/items`, { title: evidence, kind: "note", parent: topic });
  programs.set({ answers: [finding(evidence, evidence, action)] });
  assert.equal(programs.calls("question").length, 0);
  await open();
  await until(async () => (await call("GET", `/api/assistant/${project}`)).annotations.length === 1, "a note");
  await page.locator(`#stage .mnode[data-id="${topic}"] > .ink-pin`).click();
  assert.equal(await page.locator("#dialog .ink-read strong").innerText(), evidence);
  assert.match(await page.locator("#dialog .ink-read p").innerText(), /Check the irrigation pipe/);
  await page.locator(`#dialog [value="source-${entry.id}"]`).click();
  assert.equal(await page.inputValue("#ed-title"), evidence);
  await open("dashboard");
  await open();
  assert.equal(programs.calls("question").length, 1);
  await show();
  assert.match(await card.locator("[data-state]").innerText(), /Last looked at on/);
  assert.equal(await field("ideas").isChecked(), true);

  await field("enabled").uncheck();
  assert.equal(await card.locator("[data-hint]").innerText(), "", "switching off needs nothing");
  await button("Save").click();
  await said("Project assistant switched off");
  assert.deepEqual([await card.locator("[data-state]").innerText().then((text) => text.slice(0, 3)), await button("Save").count(), (await status()).enabled], ["Off", 0, false]);
});

test("what is not saved stays, and so does the place of the keyboard", async (t) => {
  const { page, card, button, field, programs, show, hint, on, call, project } = await assistant(t, { phone: true }), other = (await call("POST", "/api/projects", { name: "A cellar with a name that is far too long for the narrow screen of a phone" })).id;
  await on();
  programs.set({ models: [["model-small", "Model Small"]] });
  await show();
  await card.getByText("This model is not available.").waitFor();
  await hint("Choose an available model.");
  await field("model").selectOption("model-small");
  assert.equal(await card.locator("[data-catalog-error]").count(), 0, "with another model that is settled");
  await card.getByLabel(/A cellar/).check();
  // The page around the card is drawn again.
  await page.locator(`[data-act=set-access][data-id="${project}"][data-access=none]`).click();
  await card.getByText("(blocked under “AI access per project”)").waitFor();
  assert.deepEqual([await field("model").inputValue(), await field("project").evaluateAll((boxes) => boxes.filter((box) => box.checked).map((box) => Number(box.value))), await card.getByLabel(/Garden/).isDisabled()], ["model-small", [other], true]);
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth), "it fits on a phone");

  await button("Test connection").focus();
  await page.keyboard.press("Enter");
  await card.getByText(/Tested on/).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.name), "test");
  programs.set({ login: false });
  await button("Reload models").focus();
  await page.keyboard.press("Enter");
  await card.locator("[data-catalog-error]", { hasText: "sign in" }).waitFor();
  assert.ok(await card.getByText("Sign in to Codex on this computer first.").isVisible());
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Reload models");
  // Reading was allowed to one provider only.
  assert.ok(await field("read").isChecked());
  await field("provider").selectOption("claude");
  assert.equal(await card.getByText("Sign in to Claude Code").count(), 0, "nobody is told to sign in while that is still being checked");
  await card.getByText("Sign in to Claude Code on this computer first.").waitFor();
  assert.ok(!(await field("read").isChecked()));
});

async function replyLater(page, endpoint) {
  const delayed = Promise.withResolvers();
  await page.route(endpoint, route => delayed.resolve(route), { times: 1 });
  return {
    pending: delayed.promise,
    async finish(json) {
      const reply = page.waitForResponse(endpoint);
      await (await delayed.promise).fulfill({ json });
      await (await reply).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    },
  };
}

test("a late settings response leaves the reopened assistant draft alone", async t => {
  const { page, card, field, base, status } = await assistant(t);
  const old = await status(), first = await replyLater(page, "**/api/assistant");
  await page.goto(`${base}/#/integrations`);
  await first.pending;
  await page.locator('#side [data-page="settings"]').click();
  await page.locator(".preferences").waitFor();
  await page.locator('#side [data-page="integrations"]').click();
  await field("enabled").check();
  await card.getByLabel("Garden").check();
  await first.finish(old);
  assert.ok(await field("enabled").isChecked());
  assert.ok(await card.getByLabel("Garden").isChecked());
});

test("a late Codex test cannot confirm Claude after reopening the settings", async t => {
  const { page, card, button, field, show, hint } = await assistant(t);
  const codex = await replyLater(page, "**/api/assistant/test");
  await show();
  await field("enabled").check();
  await card.getByLabel("Garden").check();
  await field("read").check();
  await button("Test connection").click();
  const route = await codex.pending;
  assert.equal(route.request().postDataJSON().provider, "codex");
  await page.locator('#side [data-page="settings"]').click();
  await page.locator(".preferences").waitFor();
  await page.locator('#side [data-page="integrations"]').click();
  await field("enabled").check();
  await field("provider").selectOption("claude");
  await card.getByText("Subscription sign-in found.").waitFor();
  await card.getByLabel("Garden").check();
  await field("read").check();
  await hint("Test the connection first.");

  await codex.finish({ testedAt: new Date().toISOString() });
  assert.equal(await field("provider").inputValue(), "claude");
  assert.ok(await button("Save").isDisabled(), "the second provider still needs its own test");
  assert.equal(await card.getByText(/Tested on/).count(), 0);
  await button("Test connection").click();
  await card.getByText(/Tested on/).waitFor();
  assert.ok(await button("Save").isEnabled());
});

test("turning off permission elsewhere retires the pen and keeps its earlier note readable", async t => {
  const { page, programs, on, call, project, open } = await assistant(t);
  const evidence = "The garden pump failed its test.";
  await call("POST", `/api/projects/${project}/items`, { title: evidence, kind: "note", parent: null });
  await on();
  programs.set({ answers: [finding(evidence, evidence, "Check the garden pump.")] });
  await open();
  const pen = page.locator("#stage .ink-pin");
  await pen.waitFor();
  const before = programs.calls().length;
  await call("PUT", "/api/assistant", { enabled: false });
  await pen.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "One assistant note" }).click();
  assert.match(await page.locator("#dialog").innerText(), /The assistant is off for this project/);
  assert.equal(await page.locator("#dialog .ink-read strong").innerText(), evidence);
  assert.equal(programs.calls().length, before);
});

test("hidden notes come back to the map", async (t) => {
  const { page, card, programs, show, on, said, call, project } = await assistant(t);
  await on();
  const examples = [
    ["The beans have dried out.", "Water the beans in the morning."],
    ["The fence has lost its paint.", "Paint the fence before the frost arrives."],
    ["The compost bin is empty.", "Ask the neighbours about compost."],
    ["The seed packet is missing.", "Gather seeds from last summer first."],
  ];
  for (const [observation, action] of examples) {
    await call("POST", `/api/projects/${project}/items`, { title: observation, kind: "note", parent: null });
    programs.set({ answers: [finding(observation, observation, action)] });
    await call("POST", `/api/assistant/${project}/analyze`, {});
  }
  await show();
  await card.getByText("Hidden margin notes (1)").click();
  assert.match(await card.locator("details.grant-more").innerText(), /Water the beans/);
  const asked = programs.calls().length;
  await card.getByRole("button", { name: "Show again" }).click();
  await said("The note is back on the board");
  assert.match(await card.locator("details.grant-more").innerText(), /Hidden margin notes \(1\)[^]*Paint the fence/, "three stand at the map, so the oldest one made room");
  assert.ok(await card.locator("details.grant-more").evaluate((el) => el.open));
  assert.equal(programs.calls().length, asked, "that starts no program");
  await page.locator(`#side [data-act=project][data-id="${project}"]`).first().click();
  await page.getByRole("button", { name: "3 assistant notes" }).click();
  await page.locator("#menu [data-act=ink-open]", { hasText: "The beans have dried out." }).click();
  assert.match(await page.locator("#dialog .ink-read").innerText(), /Water the beans/);
});

test("a key is asked for, used and taken away again", async (t) => {
  const { page, card, button, field, show, hint } = await assistant(t), sent = [];
  let key = false, saved = { enabled: false, provider: "ollama", mode: "chatbot", model: "", read: false, cloudAvailable: true, subscriptions: [], testedAt: null, projects: [], analyses: [] };
  await page.route(/\/api\/assistant/, async (route) => {
    const what = route.request().url().split("/api/assistant")[1], body = route.request().postDataJSON();
    if (what === "/checks") return route.fallback();
    if (body) sent.push([what, body]);
    if (what === "/key" && !body.remove && sent.length === 3) return route.fulfill({ status: 400, json: { error: "Schlüsseleingabe abgebrochen." } });
    if (what === "/key") key = !body.remove;
    if (route.request().method() === "PUT") saved = { ...saved, ...body };
    await route.fulfill({ json: what === "/pending" ? { request: null } : what === "/test" ? { testedAt: new Date().toISOString() } : what ? { models: key && body.provider === "openai" ? ["gpt-6"] : [], connected: key, error: null } : saved });
  });
  await show();
  await field("enabled").check();
  await card.getByText("Ollama has no suitable model on this computer.").waitFor();
  await field("provider").selectOption("openai");
  await card.getByText("Tests and notes can cost money.").waitFor();
  assert.equal(await card.getByRole("link", { name: "Get an API key" }).getAttribute("href"), "https://platform.openai.com/api-keys");
  await button("Connect API key").click();
  await card.locator("[role=status]", { hasText: "Schlüsseleingabe abgebrochen." }).waitFor();
  await button("Connect API key").click();
  await button("Replace key").waitFor();
  assert.equal(await field("model").inputValue(), "", "a model that costs money is never chosen for anybody");
  await field("model").selectOption("gpt-6");
  await card.getByLabel("Garden").check();
  await field("read").check();
  await button("Test connection").click();
  await card.getByText(/Tested on/).waitFor();
  await button("Save").click();
  await card.getByText("To change the key, switch the assistant off and save first.").waitFor();
  assert.equal(await card.locator("[data-key], [data-forget]").count(), 0);
  await field("enabled").uncheck();
  await button("Save").click();
  await field("enabled").check();
  await button("Remove key").click();
  await page.locator("#dialog [value=go]").click();
  await button("Connect API key").waitFor();
  await hint("Choose an available model.");
  assert.deepEqual(sent.filter(([what]) => what === "/key").map(([, body]) => body), [{ provider: "openai" }, { provider: "openai" }, { provider: "openai", remove: true }]);
});

test("without the server the card says so and tries again", async (t) => {
  const { page, card, button, app } = await assistant(t);
  let fails = true;
  await page.route("**/api/assistant", (route) => (fails ? route.fulfill({ status: 500, json: { error: "Unerwarteter Fehler" } }) : route.fallback()));
  await page.goto(`${app.base}/#/integrations`);
  await button("Try again").waitFor();
  fails = false;
  await button("Try again").click();
  await card.locator("form").waitFor();
});

test("an app asks to become the assistant", async (t) => {
  const { page, card, programs, request, said, status, call, project, open, show } = await assistant(t), dialog = page.locator("#dialog"), second = (await call("POST", "/api/projects", { name: "Cellar" })).id, confirm = dialog.getByRole("button", { name: "Confirm" });
  await open("dashboard");
  request("codex", "Cellar");
  await dialog.getByText("ChatGPT · Codex as your project assistant?").waitFor();
  assert.equal(await dialog.locator("#assistant-project").inputValue(), String(second));
  assert.match(await dialog.innerText(), /excerpts of the project to OpenAI[^]*subscription quota/);
  const disclosure = dialog.locator(".assistant-scope summary");
  const viewport = page.viewportSize();
  for (const width of [390, viewport.width]) {
    await page.setViewportSize({ width, height: viewport.height });
    const layout = await disclosure.evaluate(node => {
      const text = document.createRange();
      text.selectNodeContents(node);
      const last = [...text.getClientRects()].at(-1), box = node.getBoundingClientRect();
      return { spare: box.bottom - last.bottom, line: parseFloat(getComputedStyle(node).lineHeight), overflow: node.closest("dialog").scrollWidth - node.closest("dialog").clientWidth };
    });
    assert.ok(layout.spare < layout.line, "the disclosure marker must not occupy a line of its own");
    assert.equal(layout.overflow, 0);
  }
  await disclosure.press("Enter");
  await dialog.locator("#request-scope").waitFor();
  assert.match(await dialog.innerText(), /excerpts of the project to OpenAI[^]*The scratchpad and other projects are excluded/);
  await disclosure.click();
  await dialog.locator("#request-scope").waitFor({ state: "hidden" });
  assert.equal(programs.calls().length, 0, "nothing happens before somebody says yes");
  programs.set({ probe: false });
  await confirm.click();
  await dialog.locator(".error-box").waitFor();
  assert.equal((await status()).enabled, false);
  programs.set({ probe: true });
  await dialog.locator("#assistant-project").selectOption(String(project));
  await confirm.click();
  await said("Project assistant switched on.");
  assert.deepEqual((({ enabled, provider, mode, projects }) => [enabled, provider, mode, projects])(await status()), [true, "codex", "agent", [project]]);

  // Closing the question is a no; the app can ask again at once. The card on the page follows a yes.
  await show();
  request("claude", "Attic");
  await dialog.getByText("There is no single project “Attic”").waitFor();
  assert.match(await dialog.innerText(), /Active now: ChatGPT subscription \(Codex\) · Codex-Standard/);
  await confirm.click();
  assert.ok(await dialog.isVisible(), "without a project there is nothing to allow");
  await page.keyboard.press("Escape");
  await said("Request denied.");
  await until(async () => !(await call("GET", "/api/assistant/pending")).request, "no request left");
  request("claude", "Garden");
  await confirm.click();
  await card.locator("[data-state]", { hasText: "Claude subscription (Claude Code)" }).waitFor();
  request("codex", "Garden");
  await dialog.getByText("ChatGPT · Codex as your project assistant?").waitFor();
  assert.match(await dialog.innerText(), /Active now: Claude subscription \(Claude Code\) · Claude-Code-Standard/);
  await dialog.getByRole("button", { name: "Deny" }).click();
  await until(async () => !(await call("GET", "/api/assistant/pending")).request);
  assert.equal((await status()).provider, "claude");
});

test("Organize tasks previews topics, confirms a subset, offers undo and separately opts in to future work", async t => {
  const { page, open, on, call, project, programs } = await assistant(t);
  const api = `/api/projects/${project}`, status = () => call("GET", `/api/assistant/${project}/filing`);
  const add = (kind, title, parent = null) => call("POST", `${api}/items`, { kind, title, parent });
  const garden = await add("topic", "Garden work"), known = await add("task", "Check soil", garden.id);
  const unknown = await add("task", "Print admissions"), another = await add("task", "Count seeds", garden.id);
  await open("dashboard");
  const dialog = page.locator("#dialog"), launch = page.locator(".dash .td-organize");
  const press = name => dialog.locator(`[data-organize=${name}]`).click();
  const field = task => dialog.locator(`input[value="${task.id}"]`);
  await launch.press("Enter");
  await dialog.getByText("3 open tasks without a folder").waitFor();
  assert.equal(await field(known).isChecked(), true);
  assert.equal(await field(unknown).isDisabled(), true);
  assert.equal(await dialog.locator("[data-organize=suggest]").count(), 0);
  assert.equal(programs.calls("question").length, 0);
  await press("close");
  await on();
  programs.set({ answers: [{ say: { groups: [{ branch: "Visitors", name: "Tickets", tasks: [unknown.id] }] } }] });
  await launch.click();
  await field(another).uncheck();
  await press("suggest");
  await dialog.getByText("Visitors › Tickets", { exact: false }).first().waitFor();
  assert.equal(await field(another).isChecked(), false);
  assert.equal(await field(unknown).isChecked(), true);
  assert.deepEqual((await call("GET", api)).todos.assignments, {});
  await press("apply");
  await dialog.getByText("2 tasks filed", { exact: false }).first().waitFor();
  const { todos, items } = await call("GET", api);
  assert.equal(Object.keys(todos.assignments).length, 2);
  assert.equal(todos.assignments[another.id], undefined);
  assert.equal(items.find(i => i.id === unknown.id).parent, items.find(i => i.title === "Tickets").id);
  await press("undo");
  await dialog.getByText("Filing undone.").waitFor();
  assert.deepEqual((await call("GET", api)).todos.assignments, {});
  await press("automatic");
  assert.match(await dialog.innerText(), /Garden[^]*codex · model-large/);
  assert.equal((await status()).automatic, false);
  await press("on");
  await dialog.getByText("Automatic filing is on for this project.").waitFor();
  assert.equal((await status()).automatic, true);
  await press("close");
  await launch.click();
  await press("automatic");
  await press("off");
  await dialog.getByText("Automatic filing is off.").waitFor();
  assert.equal((await status()).automatic, false);
  assert.equal(programs.calls("question").length, 1);
});

test("Organize tasks automatically files an ordinary new task and checks an upload while the project stays open", async t => {
  const { page, open, on, call, project, programs, base } = await assistant(t);
  const api = `/api/projects/${project}`, state = () => call("GET", api);
  const { id: topic } = await call("POST", `${api}/items`, { kind: "topic", title: "Greenhouse", parent: null });
  await open("dashboard");
  await on();
  const dialog = page.locator("#dialog"), press = name => dialog.locator(`[data-organize=${name}]`).click();
  await page.locator(".dash .td-organize").click();
  await press("automatic");
  await press("on");
  await dialog.locator("[data-organize=off]").waitFor();
  await press("close");
  await page.locator(".dash header [data-act=todo-new]").click();
  await page.locator("#todo-new-title").fill("Greenhouse repairs");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const task = (await state()).items.find(i => i.title === "Greenhouse repairs");
  await until(async () => (await state()).todos.assignments[task.id]?.length, "task filed by watcher");
  assert.equal((await state()).items.find(i => i.id === task.id).parent, topic);
  assert.equal(programs.calls("question").length, 0);
  const review = page.locator("#toast.show").getByRole("button", { name: "Review" });
  await review.click();
  await dialog.getByText("1 task filed", { exact: true }).waitFor();
  await press("close");
  const quote = "Please order window panes for the greenhouse.";
  const response = await fetch(`${base}${api}/files?name=work.txt&parent=root`, { method: "POST", headers: { "content-type": "text/plain" }, body: quote });
  assert.equal(response.status, 200);
  const [{ id: upload }] = await response.json();
  programs.set({ answers: [{ say: { groups: [{ topic, add: [{ upload, quote, title: "Order window panes" }] }] } }, { say: { keep: [1] } }] });
  await until(async () => (await state()).items.some(i => i.title === "Order window panes"), "to-do from the new upload");
  await review.click();
  await dialog.getByRole("button", { name: "Order window panes" }).waitFor();
  assert.match(await dialog.innerText(), /1 upload checked/);
  await press("undo");
  await dialog.getByText("Filing undone.").waitFor();
  const after = await state();
  assert.ok(after.items.some(i => i.id === upload));
  assert.ok(!after.items.some(i => i.title === "Order window panes"));
  assert.equal(programs.calls("question").length, 2);
});
test("a description draft is requested explicitly, cited and saved only after review", async t => {
  const { page, open, on, call, project, programs, items } = await assistant(t);
  const quote = "Replicas are displayed instead of the originals.", description = "The museum exhibits copies to protect fragile originals.";
  const entry = await call("POST", `/api/projects/${project}/items`, { title: "Exhibition notes", kind: "document", body: quote });
  const original = async () => (await items()).find(item => item.id === entry.id), before = await original();
  await on();
  // Clear the separately enabled background analysis before opening the board.
  await call("POST", `/api/assistant/${project}/analyze`, {});
  programs.forget();
  programs.set({ answers: [{ say: { description: null, quote: null } }, { say: { description, quote } }] });
  await open();
  await page.locator("#top [data-act=areas]").click();
  await page.locator('#menu [data-section="documents"], #menu [data-key="documents"]').click();
  await page.locator(`.reading [data-file="${entry.id}"]`).click();
  await page.locator(".reading [data-act=describe-entry]").click();
  const dialog = page.locator("#dialog"), ask = dialog.getByRole("button", { name: "Ask for a draft" }), field = dialog.locator("#entry-description");
  await ask.waitFor();
  assert.match(await dialog.innerText(), /model-large.*text excerpt.*vision and working rules.*Charges/);
  assert.equal(programs.calls("question").length, 0);
  await ask.click();
  await dialog.getByText(/There is not enough readable information.*main point/).waitFor();
  assert.equal(await field.inputValue(), "");
  await ask.click();
  await dialog.locator("q").waitFor();
  assert.equal(await dialog.locator("q").textContent(), quote);
  assert.equal(await field.inputValue(), "");
  await dialog.getByRole("button", { name: "Use this draft" }).click();
  assert.equal(await field.inputValue(), description);
  assert.deepEqual(await original(), before);
  await field.fill(description + " For the winter show.");
  await dialog.locator(".actions .primary").click();
  await dialog.waitFor({ state: "hidden" });
  const result = await original();
  assert.equal(result.body, quote);
  assert.equal(result.metadata[0].value, description + " For the winter show.");
});
