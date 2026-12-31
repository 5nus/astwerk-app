// The frame: dialogs, everything that adds something, keys, and no network.
import assert from "node:assert/strict";
import test from "node:test";
import { astwerk, until } from "./page.mjs";

test("leaving aborts an outstanding revision check without an offline warning and allows a new check [B66]", async t => {
  const { page, open, project } = await astwerk(t);
  await open("dashboard");
  const result = await page.evaluate(async () => {
    const send = window.fetch, started = Promise.withResolvers();
    window.fetch = (url, init) => {
      if (!String(url).endsWith("/rev")) return send(url, init);
      window.fetch = send;
      return new Promise((resolve, reject) => {
        started.resolve(init.signal);
        init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    };
    dispatchEvent(new Event("online"));
    const signal = await started.promise;
    dispatchEvent(new Event("pagehide"));
    await new Promise(resolve => setTimeout(resolve, 0));
    return [!!signal?.aborted, !!document.querySelector(".connection-lost")];
  });
  assert.deepEqual(result, [true, false]);
  const response = page.waitForResponse(`**/api/projects/${project}/rev`);
  await page.evaluate(() => dispatchEvent(new Event("online")));
  assert.equal((await response).status(), 200);
  await page.reload();
  await page.locator(".dash").waitFor();
});

test("a project that an app creates, renames or puts away shows everywhere, but not while somebody is typing [B151]", async t => {
  const { page, base, call, open, project } = await astwerk(t);
  const side = page.locator("#side .projects"), row = (name) => side.locator(".ol-name", { hasText: name }), change = async (id, method, what, body = {}) =>
    call(method, `/api/projects/${id}${what}`, { ...body, expected_revision: (await call("GET", "/api/projects")).find((each) => each.id === id).rev });
  // Whoever has just connected an app is on this page, and no project is open.
  await page.goto(`${base}/#/integrations`);
  const access = page.locator("[data-section=access]");
  await access.waitFor();
  const { id: boat } = await call("POST", "/api/projects", { name: "Boat" });
  await row("Boat").waitFor();
  await access.getByText("Boat").waitFor();
  assert.match(page.url(), /#\/integrations$/, "the page stays");

  // The open project knows nothing of the others.
  await open("dashboard");
  await change(boat, "PATCH", "", { name: "Ship" });
  await row("Ship").waitFor();
  await page.locator("#search").focus();
  const { id: house } = await call("POST", "/api/projects", { name: "House" });
  await page.waitForTimeout(3000);
  assert.equal(await row("House").count(), 0, "nothing moves under somebody who is typing");
  await page.locator("#search").blur();
  await row("House").waitFor();
  await change(house, "POST", "/trash");
  await change(boat, "POST", "/archive");
  await row("House").waitFor({ state: "detached" });
  await row("Ship").waitFor({ state: "detached" });
  assert.deepEqual(await side.locator(".ol-name").allInnerTexts(), ["Garden"]);
  assert.match(page.url(), new RegExp(`#/p/${project}/dashboard$`));
});

test("without the first steps, too, the first project of an app opens by itself [B151]", async t => {
  const { page, base, call } = await astwerk(t, { start: true });
  await page.goto(base);
  await page.locator("#start [data-act=start-skip]").click();
  await page.locator(".welcome h1", { hasText: "Welcome" }).waitFor();
  const { id } = await call("POST", "/api/projects", { name: "Boat" });
  await page.waitForURL(`**/#/p/${id}**`);
  await page.locator("#side .proj[aria-current=page]", { hasText: "Boat" }).waitFor();
});

test("the dashboard fetches its data while search loads and accepts the first keystroke", async t => {
  const { page, base, project } = await astwerk(t, { context: { serviceWorkers: "block" } });
  let release;
  const pause = new Promise(resolve => { release = resolve; });
  await page.route("**/shell/search.js", async route => { await pause; await route.continue(); });
  const data = page.waitForResponse(`**/api/projects/${project}`, { timeout: 3500 });
  try {
    await page.goto(`${base}/#/p/${project}/dashboard`, { waitUntil: "commit" });
    await data;
    assert.equal(await page.locator(".dash").count(), 0, "a half-ready project must not be offered");
  } finally { release(); }
  await page.locator(".dash").waitFor();
  await page.keyboard.press("Control+k");
  await page.keyboard.type("abc");
  assert.equal(await page.locator("#search").inputValue(), "abc");
  await page.locator("#search-pop").waitFor();
});

test("the next dialog keeps its own answer when the last one is reported late (B12)", async (t) => {
  const { page, open } = await astwerk(t);
  await open("dashboard");
  assert.deepEqual(await page.evaluate(async () => {
    const { html, openDialog } = await import("/core.js"), out = [];
    const show = (name) => openDialog(html`<h2>${name}</h2><button value="go" class="btn">OK</button>`).then((answer) => out.push(`${name} ${answer}`));
    show("first");
    document.querySelector("#dialog").close("cancel");
    const second = show("second");
    await new Promise((next) => setTimeout(next, 100));
    document.querySelector("#dialog button").click();
    await second;
    return out;
  }), ["first cancel", "second go"]);
});

test("a notice can be read and reached while a dialog is open", async (t) => {
  const { page, open } = await astwerk(t), toast = page.locator("#toast");
  await open("dashboard");
  const show = (text) => page.evaluate(async (text) => { const { toast } = await import("/core.js"); toast(text, "", { label: "Undo", run: () => { document.title = text; } }); }, text);
  const dialog = (title) => page.evaluate(async (title) => { const { html, openDialog } = await import("/core.js"); openDialog(html`<h2>${title}</h2><div class="actions"><button value="cancel" class="btn">Close</button></div>`); }, title);
  const place = () => toast.evaluate((el) => { const { left, bottom, height, margin, color } = getComputedStyle(el); return [left, bottom, height, margin, color]; });
  await show("on the page");
  const usual = await place();
  await dialog("Open");
  await show("above");
  assert.deepEqual(await place(), usual, "it stays where it always is");
  await toast.locator("button").click();
  assert.equal(await page.title(), "above");
  await show("still there");
  await page.locator("#dialog .btn").click();
  await toast.locator("button").click();
  assert.equal(await page.title(), "still there");
  await show("before the next one");
  await dialog("Next");
  assert.equal(await toast.count(), 1);
});

test("a menu anchored during a move stays inside the phone window", async t => {
  const { page, open } = await astwerk(t, { phone: true });
  await open("dashboard");
  for (const point of [{ x: 124, y: 1033 }, { x: 515, y: -86 }, { x: 63, y: 170 }]) {
    const box = await page.evaluate(async at => {
      const { popMenu } = await import("/core.js"), menu = document.querySelector("#menu");
      popMenu(document.querySelector("#top"), ["One", "Two", "Three"].map(label => ({ label, act: "help" })), at);
      const { left, top, bottom, right } = menu.getBoundingClientRect();
      return { left, top, bottom, right };
    }, point);
    assert.ok(box.top >= 8 && box.bottom <= 836 && box.left >= 8 && box.right <= 382, JSON.stringify(box));
    if (point.y === 170) assert.equal(box.top, 176);
    await page.keyboard.press("Escape");
  }
});

test("drawing again leaves alone what somebody opened, typed or is at", async (t) => {
  const { page, open } = await astwerk(t);
  await open("dashboard");
  assert.deepEqual(await page.evaluate(async () => {
    const { draw, fill, html } = await import("/core.js"), el = document.body.appendChild(document.createElement("div")), out = [];
    const show = (n, open, how = draw) => how(el, html`<p>${n}</p><details ${open && "open"}><summary>More</summary></details><input value="stored">`), at = (selector) => el.querySelector(selector);
    show(1, false, fill);
    at("details").open = true;
    at("input").value = "typed";
    at("input").focus();
    show(2);
    out.push(at("p").textContent, at("details").open, at("input").value, document.activeElement === at("input"));
    show(3, true);
    at("details").open = false;
    show(4, true);
    out.push(at("details").open);
    show(5);
    at("details").open = true;
    show(6, true);
    show(7);
    out.push(at("details").open);
    el.remove();
    return out;
  }), ["2", true, "typed", true, false, false]);
});

test("settings use the space beside the sidebar and leave room for touch controls", async t => {
  const { page, base } = await astwerk(t, { phone: true, language: "de" });
  await page.goto(`${base}/#/settings`);
  const line = page.locator(".set-line").first();
  await line.waitFor();
  for (const name of ["Animationen der Mindmap", "Lichtfluss zwischen Mindmap und Arbeitsbereichen"]) {
    const active = page.getByRole("radiogroup", { name }).getByRole("radio", { checked: true });
    assert.equal(await active.evaluate(el => getComputedStyle(el, "::before").boxShadow), "none");
  }
  for (const [width, gap, stacked, height] of [[390, 10, true, 38], [900, 10, false, 32], [901, 74, true, 32], [1100, 74, false, 32]]) {
    await page.setViewportSize({ width, height: 844 });
    const view = await page.locator("#view").boundingBox(), title = await page.locator(".settings .page-head").boundingBox();
    const label = await line.locator("h3").boundingBox(), choice = await line.locator("button").first().boundingBox();
    assert.equal(title.y - view.y, gap, "top spacing at " + width);
    assert.equal(choice.y >= label.y + label.height, stacked, "placement at " + width);
    assert.ok(Math.abs(choice.height - height) < .01, "language button at " + width);
  }
});

test("Settings and Your AI each begin at the top, and keep their place while they are drawn again [B163]", async t => {
  const { page, base } = await astwerk(t);
  await page.setViewportSize({ width: 1100, height: 640 });
  await page.goto(`${base}/#/integrations`);
  const top = () => page.locator("#view > .settings").evaluate((el) => el.scrollTop), open = (name) => page.locator(`#side [data-page="${name}"]`).click();
  for (const [here, there, heading] of [["integrations", "settings", "Settings"], ["settings", "integrations", "Your AI"]]) {
    await page.locator(here === "settings" ? "#view .preferences [data-section=export]" : "#view [data-app]").first().waitFor();
    await page.locator("#view > .settings").evaluate((el) => { el.scrollTop = 500; });
    // The same page once more, as after every change: whoever reads there stays there.
    const asked = page.waitForResponse((response) => new URL(response.url()).pathname === (here === "settings" ? "/api/info" : "/api/connect"));
    await open(here);
    await asked;
    assert.equal(await top(), 500);
    await open(there);
    await page.locator("#view .page-head h1", { hasText: heading }).waitFor();
    assert.equal(await top(), 0, `${there} opens at its beginning`);
  }
});

test("a settings refresh keeps keyboard focus on appearance and project access", async t => {
  const { page, base } = await astwerk(t);
  for (const [view, action, endpoint] of [["settings", "set-theme", "info"], ["integrations", "set-access", "connect"]]) {
    await page.goto(`${base}/#/${view}`);
    const radio = page.locator(`#view [data-act="${action}"][aria-checked=true]`).first();
    await radio.focus();
    const before = await radio.evaluate(el => ({ ...el.dataset }));
    // Wait for changed content on the page. A refresh can reuse the focused element.
    const marker = `Refreshed ${view}`;
    await page.route(`**/api/${endpoint}`, async route => {
      const response = await route.fetch(), data = await response.json();
      if (endpoint === "info") data.data = marker;
      else data.apps.find(app => app.id === "chatgpt").vendor = marker;
      await route.fulfill({ response, json: data });
    });
    await page.locator(`#side [data-page="${view}"]`).dispatchEvent("click");
    await page.locator("#view").getByText(marker).first().waitFor();
    assert.deepEqual(await page.evaluate(() => ({ ...document.activeElement.dataset })), before);
    assert.ok(await radio.evaluate(el => el === document.activeElement));
  }
});

test("the seventh project folder fills a gap in the palette and keeps its colour on hover", async t => {
  const { page, open, call } = await astwerk(t);
  const folders = ["violet", "blue", "teal", "green", "amber", "rose"].map((color, i) =>
    ({ key: `f-${i}`, name: `Folder ${i + 1}`, color, children: [] }));
  await call("PUT", "/api/workspace/layout", { expected_revision: 0, root: folders.map(({ key }) => key), folders });
  await open("dashboard");
  await page.locator('[data-act="new-project-folder"]').click();
  await page.locator("#project-folder-name").fill("Seventh");
  await page.locator("#dialog .btn.primary").click();
  const last = page.locator("#side .folder-row", { hasText: "Seventh" });
  await last.hover();
  const hues = await page.locator(".project-folder").evaluateAll((nodes) =>
    nodes.map(node => Number(getComputedStyle(node).getPropertyValue("--folder-hue"))).sort((a, b) => a - b));
  assert.equal(hues.length, 7);
  for (const [i, hue] of hues.entries()) assert.ok((hues[i + 1] ?? hues[0] + 360) - hue >= 30);
  assert.equal(await last.locator(".ol-name").evaluate(node => getComputedStyle(node).color),
    await last.locator(".fold-front").evaluate(node => getComputedStyle(node).fill));
});

test("a rejected sidebar folder keeps its name and colour through a retry", async t => {
  const { page, open, call } = await astwerk(t, { context: { serviceWorkers: "block" } });
  const dialog = page.locator("#dialog"), name = page.locator("#project-folder-name"), color = page.locator("#project-folder-color");
  const save = () => dialog.locator(".btn.primary").click(), read = () => call("GET", "/api/workspace/layout");
  await open("dashboard");
  await page.locator('[data-act="new-project-folder"]').click();
  await name.fill("Spring");
  await page.route("**/api/workspace/layout", route => route.fulfill({ status: 422, json: { error: "Please retry" } }), { times: 1 });
  await save();
  await page.locator("#dialog:not([open]), #dialog [role=alert]").first().waitFor({ state: "attached" });
  assert.ok(await dialog.isVisible(), "the name stays editable");
  assert.equal(await name.inputValue(), "Spring");
  assert.equal((await read()).folders.length, 0);
  await save();
  await dialog.waitFor({ state: "hidden" });
  const first = await read();
  assert.equal(first.folders.length, 1);
  await page.locator("#side .folder-row").hover();
  await page.locator('[data-act="project-folder-menu"]').click();
  await page.locator('#menu [data-act="edit-project-folder"]').click();
  await name.fill("Summer");
  await color.selectOption("green");
  // A second client has filed the project in this folder.
  const [folder] = first.folders;
  const projects = first.root.filter(key => key !== folder.key);
  await call("PUT", "/api/workspace/layout", { root: [folder.key], folders: [{ ...folder, children: projects }], expected_revision: first.revision });
  await save();
  await dialog.locator("[role=alert]").waitFor();
  assert.equal(await name.inputValue(), "Summer");
  assert.equal(await color.inputValue(), "green");
  await save();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual((await read()).folders, [{ ...folder, name: "Summer", color: "green", children: projects }]);
  await page.locator("#side .folder-row .proj:focus").waitFor();
  await page.locator(`#side [data-row="${projects[0]}"]`).hover();
  await page.locator('#side [data-act="project-move"]').first().click();
  await page.locator('#menu [data-act="project-choose-folder"]').click();
  await dialog.locator("#project-destination").selectOption("");
  await page.route("**/api/workspace/layout", route => route.fulfill({ status: 422, json: { error: "Please retry" } }), { times: 1 });
  await save();
  await dialog.locator("[role=alert]").waitFor();
  assert.equal(await dialog.locator("#project-destination").inputValue(), "");
  assert.deepEqual((await read()).folders[0].children, projects);
  await save();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual((await read()).root, [folder.key, ...projects]);
});

test("text, files and a new entry come in through their dialogs", async (t) => {
  const { page, open, items } = await astwerk(t), titles = async () => (await items()).map(({ title }) => title), dialog = page.locator("#dialog");
  const importing = async () => { await page.locator('[data-act="project-menu"]').click(); await page.locator('#menu [data-act="capture"]').click(); };
  await open("dashboard");
  await importing();
  await page.locator("#cap-text").fill("# Raised bed\n\nOak boards.\n\n- [ ] Buy soil");
  await page.locator("#cap-go:enabled").click();
  await until(async () => (await titles()).includes("Buy soil"));
  await importing();
  await page.locator("#cap-files").setInputFiles([{ name: "plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF") }]);
  await until(async () => (await items()).some(({ fileName }) => fileName === "plan.pdf"));
  // Copied from a field of the page, pasted outside of any.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("From the clipboard");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+v");
  await dialog.locator("#cap-text").waitFor();
  assert.equal(await page.locator("#cap-text").inputValue(), "From the clipboard");
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  await page.locator("#nw-title").fill("Decide which bed gets the tomatoes");
  await dialog.locator(".k-task").click();
  await page.locator("#nw-title").press("Enter");
  await until(async () => (await items()).some(({ kind, title }) => kind === "task" && title === "Decide which bed gets the tomatoes"));
});

for (const [action, field, method, path] of [
  ["new-project", "np-name", "POST", null], ["rename-project", "rp-name", "PATCH", ""],
  ["document", "nw-title", "POST", "/items"], ["task", "nw-title", "PUT", "/todos"], ["capture", "cap-text", "POST", "/capture"],
]) test(`rejected write keeps the dialog for a retry · ${action}`, async t => {
  const { page, open, project, items, call } = await astwerk(t, { context: { serviceWorkers: "block" } });
  const dialog = page.locator("#dialog"), name = "Winter garden", input = dialog.locator("#" + field);
  const address = "/api/projects" + (path === null ? "" : "/" + project + path);
  const count = async () => field.endsWith("name") ? (await call("GET", "/api/projects")).filter(p => p.name === name).length
    : (await items()).filter(entry => entry.title === name).length;
  await open("dashboard");
  if (action === "new-project") await page.locator('#side [data-act="new-project"]').click();
  else if (field === "nw-title") {
    await page.keyboard.press("n");
    await dialog.locator(".k-" + action).click();
  } else {
    await page.locator('[data-act="project-menu"]').click();
    await page.locator(`#menu [data-act="${action}"]`).click();
  }
  const value = action === "capture" ? "# " + name + "\n\nRaised beds" : name;
  await input.fill(value);
  if (action === "new-project") await dialog.locator("#np-structure").selectOption(String(project));
  if (action === "document") assert.equal(await dialog.locator("#nw-template, .kind-opt svg").count(), 0);
  if (action === "capture") {
    await dialog.locator("#cap-origin").fill("Garden club");
    await dialog.locator("#cap-target").selectOption("root");
    await dialog.locator("#cap-go:enabled").waitFor();
  }
  const writes = [];
  await page.route("**" + address, async route => {
    const r = route.request();
    if (r.method() !== method || r.postDataJSON().dry) return route.continue();
    writes.push(r.postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 422, json: { error: "Please retry" } });
    if (writes.length === 2 && method !== "PATCH") {
      assert.equal((await route.fetch()).status(), 200);
      return route.abort();
    }
    return route.continue();
  });
  const submit = dialog.locator("button.primary");
  await submit.click();
  await page.locator("#dialog:not([open]), #dialog [role=alert]").first().waitFor({ state: "attached" });
  assert.ok(await dialog.isVisible(), "save failed with the draft still in the dialog");
  assert.equal(await dialog.locator("[role=alert]").innerText(), "Please retry");
  assert.equal(await input.inputValue(), value);
  assert.equal(await count(), 0);
  await submit.click();
  if (method !== "PATCH") {
    await dialog.locator("[role=alert]", { hasText: "No connection" }).waitFor();
    assert.equal(await count(), 1);
    await submit.click();
  }
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await count(), 1);
  assert.equal(writes.length, method === "PATCH" ? 2 : 3);
  for (const attempt of writes.slice(1)) assert.deepEqual(attempt, writes[0]);
});

for (const kind of ["task", "document"]) test(`a failed refresh never offers to create the same ${kind} twice`, async t => {
  const { page, open, project, items } = await astwerk(t, { context: { serviceWorkers: "block" } });
  await open("dashboard");
  await page.keyboard.press("n");
  const dialog = page.locator("#dialog");
  await dialog.locator(".k-" + kind).click();
  await dialog.locator("#nw-title").fill("Garden fence");
  await page.route("**/api/projects/" + project, route => route.fulfill({ status: 500, json: { error: "Refresh failed" } }), { times: 1 });
  await dialog.locator("button.primary").click();
  await page.getByText("Refresh failed", { exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden", timeout: 2000 });
  assert.equal((await items()).filter(entry => entry.kind === kind && entry.title === "Garden fence").length, 1);
});

test("a hidden source address never prevents creating a document", async t => {
  const { page, open, items } = await astwerk(t);
  await open("dashboard");
  await page.keyboard.press("n");
  const dialog = page.locator("#dialog"), url = dialog.locator("#nw-url");
  await dialog.locator("#nw-title").fill("Garden plans");
  await dialog.locator(".k-source").click();
  await url.fill("unfinished");
  const valid = () => dialog.locator("form").evaluate(form => form.checkValidity());
  assert.equal(await valid(), false);
  await dialog.locator(".k-document").click();
  assert.equal(await valid(), true);
  await dialog.locator(".k-source").click();
  assert.equal(await url.inputValue(), "unfinished");
  assert.equal(await valid(), false);
  await dialog.locator(".k-document").click();
  await dialog.locator("#nw-title").press("Enter");
  await until(async () => (await items()).some(entry => entry.kind === "document" && entry.title === "Garden plans" && !entry.url));
});

test("only the current preview permits adding text, and Escape asks before discarding it", async t => {
  const { page, open, items } = await astwerk(t, { context: { serviceWorkers: "block" } });
  await open("dashboard");
  await page.locator('[data-act="project-menu"]').click();
  await page.locator('#menu [data-act="capture"]').click();
  const button = page.locator("#cap-go"), text = page.locator("#cap-text"), target = page.locator("#cap-target");
  await text.fill("# Seed bank");
  await page.locator("#cap-go:enabled").waitFor();
  let release, calls = 0;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route("**/capture", async route => {
    calls++;
    if (calls === 1) {
      await wait;
      return route.fulfill({ json: [{ kind: "topic", title: "Obsolete", children: [] }] });
    }
    return route.fulfill({ status: 422, json: { error: "Cannot preview" } });
  });
  await target.selectOption("root");
  await until(() => calls === 1);
  let stale;
  try {
    assert.ok(await button.isDisabled(), "the previous filing choice no longer applies");
    await text.fill("# Seed bank\n\nOld varieties");
    assert.ok(await button.isDisabled());
    await page.getByText("Cannot preview", { exact: true }).waitFor();
    stale = page.waitForResponse(res => res.url().endsWith("/capture") && res.ok());
  } finally { release(); }
  await (await stale).finished();
  await page.keyboard.press("Tab");
  assert.equal(await page.locator("#cap-preview").innerText(), "Cannot preview");
  assert.ok(await button.isDisabled());
  page.once("dialog", dialog => dialog.dismiss());
  await page.keyboard.press("Escape");
  assert.equal(await text.inputValue(), "# Seed bank\n\nOld varieties");
  page.once("dialog", dialog => dialog.accept());
  await page.keyboard.press("Escape");
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.equal(calls, 2);
  assert.equal((await items()).some(entry => entry.title === "Seed bank"), false);
});

test("a page from outside becomes a source", async (t) => {
  const { page, base, project, items } = await astwerk(t);
  await page.goto(`${base}/#/clip?${new URLSearchParams({ url: "https://example.org/a", title: "An article", text: "One sentence." })}`);
  await page.locator("#clip-project").selectOption(String(project));
  await page.locator("#dialog .btn.primary").click();
  await until(async () => (await items()).some(({ url, body, kind }) => url === "https://example.org/a" && body === "> One sentence." && kind === "source"));
});

test("a hint follows the hovered control and leaves its title intact afterwards", async t => {
  const { page, open } = await astwerk(t);
  await open("dashboard");
  await page.keyboard.press("s");
  const side = page.locator('#top [data-act="toggle-side"]'), menu = page.locator('#top [data-act="project-menu"]');
  const tip = page.locator("#hint:popover-open"), first = await side.getAttribute("title"), second = await menu.getAttribute("title");
  assert.ok(first && second && first !== second);
  await side.hover();
  await tip.waitFor();
  assert.equal(await tip.innerText(), first);
  await menu.hover();
  await until(async () => await tip.textContent() === second);
  assert.equal(await side.getAttribute("title"), first);
  await page.mouse.move(0, 0);
  await tip.waitFor({ state: "hidden" });
  assert.equal(await menu.getAttribute("title"), second);
});

test("search removes stale rows and can open each project with the same name", async t => {
  const { page, open, call } = await astwerk(t), ids = [];
  for (let i = 0; i < 3; i++) ids.push((await call("POST", "/api/projects", { name: "Moving" })).id);
  await open("dashboard");
  await page.keyboard.press("Control+k");
  const input = page.locator("#search"), matches = page.locator(".sp-cmd").filter({ hasText: "Moving" });
  await input.fill("Moving");
  await until(async () => await matches.count() === 3);
  assert.deepEqual((await matches.evaluateAll(buttons => buttons.map(el => el.closest(".sp-row").dataset.key))).sort(), ids.map(id => "project-" + id).sort());
  await input.fill("filter");
  await until(async () => await matches.count() === 0);
  await input.fill("> Moving");
  await matches.nth(1).click();
  await page.waitForURL(`**/#/p/${ids[1]}/**`);
});

test("keys lead to the views, the search and out of it again", async (t) => {
  const { page, open } = await astwerk(t), hash = () => page.evaluate(() => location.hash.split("/").at(-1));
  await open("dashboard");
  for (const [key, view] of [["3", "control"], ["4", "contents"], ["1", "tree"], ["2", "dashboard"]]) {
    await page.keyboard.press(key);
    await until(async () => await hash() === view, `at ${view}`);
  }
  await page.keyboard.press("Control+k");
  await page.locator("#search:focus").waitFor();
  await page.keyboard.type("vegetables");
  await page.locator(".sp-opt").first().waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#search-pop").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#search").inputValue(), "", "one press closes the search and empties it, in Firefox too (B13)");
  await page.keyboard.press("s");
  assert.ok(await page.evaluate(() => document.body.classList.contains("side-closed")));
});

test("reloading during a background import leaves no error from the old page", async t => {
  const { page, base } = await astwerk(t, { context: { serviceWorkers: "block" } });
  const errors = [], release = Promise.withResolvers();
  page.on("console", message => {
    if (message.type() === "error" && !/^(Failed to load resource|Viewport argument key "interactive-widget")/.test(message.text())) errors.push(message.text());
  });
  let requests = 0;
  await page.route("**/board/board.js", async route => {
    if (++requests === 1) await release.promise;
    await route.continue();
  });
  try {
    // Reload when the settings are usable, even if the held request delays load.
    await page.goto(base + "/#/settings", { waitUntil: "commit" });
    await page.locator(".set-line").first().waitFor();
    await until(() => requests === 1, "the first background import starts");
    const [response] = await Promise.all([page.waitForResponse("**/board/board.js"), page.reload()]);
    assert.ok(response.ok(), "the second import succeeded");
  } finally { release.resolve(); }
  await page.locator(".set-line").first().waitFor();
  await until(() => requests === 2, "the new page loads its own copy");
  assert.deepEqual(errors, []);
});

test("a failed background import still identifies the part on the current page", async t => {
  const { page, base } = await astwerk(t, { context: { serviceWorkers: "block" } });
  await page.route("**/board/board.js", route => route.abort());
  const failed = page.waitForEvent("console", msg => msg.type() === "error" && msg.text().startsWith("board: "));
  await page.goto(base + "/#/settings");
  assert.ok((await failed).text().length > "board: ".length);
  await page.locator(".set-line").first().waitFor();
});

test("without the server the page says so and offers to try again", async (t) => {
  const { app, page, open } = await astwerk(t);
  await open("dashboard");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await app.stop();
  await page.reload();
  await page.getByText("Astwerk is offline").waitFor();
  assert.ok(await page.getByText("Try again").isVisible());
});
