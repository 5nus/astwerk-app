import assert from "node:assert/strict";
import { test } from "node:test";
import { astwerk } from "./page.mjs";

// Lose the response only after the actual test board accepted the change.
async function interrupt(page, url) {
  const pattern = "**" + url;
  await page.route(pattern, async route => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    await route.abort();
  });
  return () => page.unroute(pattern);
}

test("F02/P03: invalid JSON file encoding does not silently insert a replacement character", async t => {
  const { page, open, call } = await astwerk(t);
  await open();
  const before = await call("GET", "/api/projects");
  const error = await page.evaluate(async () => {
    const { importProject } = await import("/shell/add.js");
    const file = new File(['{"format":"astwerk","version":1,"project":{"name":"L', Uint8Array.of(0xe4), 'rche"},"items":[],"links":[]}'], "test.astwerk.json");
    try { await importProject(file); } catch (error) { return error.message; }
    return "";
  });
  assert.match(error, /UTF-8/);
  assert.deepEqual(await call("GET", "/api/projects"), before);
});

test("U03/UI-4: after a reload the same temporary save uses its earlier receipt without retaining its text", async t => {
  const { page, open, project, call } = await astwerk(t);
  const url = `/api/projects/${project}/temporary`, text = "private short-lived text";
  const send = async () => {
    await page.evaluate(async text => { (await import("/rooms/temporary.js")).addTemporaryDialog(text); }, text);
    await page.locator("#tp-go").click();
  };
  await open();
  const resume = await interrupt(page, url);
  await send();
  await page.locator("#dialog .error-box").waitFor();
  await resume();
  assert.ok(!(await page.evaluate(() => JSON.stringify(sessionStorage))).includes(text));
  await page.reload();
  await page.locator("#view > *:not(.waiting)").first().waitFor();
  await send();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await call("GET", url)).items.map(item => item.body), [text]);
  // Once confirmed, an intentional identical creation is a separate action.
  await send();
  await page.locator("#dialog").waitFor({ state: "hidden" });
  assert.equal((await call("GET", url)).items.length, 2);
});

for (const temporary of [false, true]) test("U03: a repeated " + (temporary ? "temporary" : "regular") + " file after reload is stored once", async t => {
  const { page, open, project, call, items } = await astwerk(t);
  const url = `/api/projects/${project}` + (temporary ? "/temporary" : "");
  const send = () => page.evaluate(async temporary => {
    const file = new File(["private attachment"], "test.txt", { type: "text/plain" });
    if (temporary) await (await import("/rooms/temporary.js")).temporaryFiles([file]);
    else await (await import("/shell/add.js")).upload([file], null);
  }, temporary);
  await open();
  const resume = await interrupt(page, url + "/files?*");
  await send();
  await resume();
  assert.ok(!(await page.evaluate(() => JSON.stringify(sessionStorage))).includes("private attachment"));
  await page.reload();
  await page.locator("#view > *:not(.waiting)").first().waitFor();
  await send();
  const current = temporary ? (await call("GET", url)).items : await items();
  assert.equal(current.filter(x => x.fileName === "test.txt" || x.body === "private attachment").length, 1);
});

for (const type of ["items", "capture"]) test("U03/UI-4: a reopened " + type + " form confirms previous creation once", async t => {
  const { page, open, project, items } = await astwerk(t);
  const url = `/api/projects/${project}/${type}`;
  const send = () => page.evaluate(async ({ type, url }) => {
    const { createOnce, openDialog, html } = await import("/core.js");
    const dialog = openDialog(html`<h2>Save</h2><div class="actions"></div>`, false, () => {});
    const payload = type === "items" ? { title: "Test", body: "test note", parent: null } : { text: "# Test\n\ntest note", parent: null };
    try { await createOnce("POST", url, payload); }
    catch (error) { return error.message; }
    finally { document.querySelector("#dialog").close(); await dialog; }
  }, { type, url });
  await open("dashboard");
  const resume = await interrupt(page, url);
  assert.match(await send(), /connection/i);
  await resume();
  await send();
  assert.equal((await items()).filter(x => x.title === "Test").length, 1);
});

test("P01/R2: a new-project dialog pins the generation even while deriving topics from another project", async t => {
  const { page, project, open, call } = await astwerk(t);
  await open("dashboard");
  const before = await call("GET", "/api/projects");
  const status = await page.evaluate(async project => {
    const { createOnce, openDialog, setGeneration, html } = await import("/core.js");
    setGeneration(77);
    openDialog(html`<h2>Create</h2><div class="actions"></div>`, false, () => {});
    setGeneration(0);
    try { await createOnce("POST", "/api/projects", { name: "New", topicsFrom: project }); }
    catch (error) { return error.status; }
  }, project);
  assert.equal(status, 409);
  assert.deepEqual(await call("GET", "/api/projects"), before);
});

test("F02/P03: JSON file input recognizes marked UTF-16 and rejects a partial sequence or raw NUL", async t => {
  const { page, open } = await astwerk(t);
  await open();
  const result = await page.evaluate(async () => {
    const { jsonFile } = await import("/core.js");
    const payload = JSON.stringify({ title: "Lärche 🗂" }), bytes = Uint8Array.from([255, 254, ...payload.split("").flatMap(ch => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8])]);
    const read = value => jsonFile(new Blob([value])).catch(error => error.message);
    return Promise.all([read(bytes), read(bytes.slice(0, -1)), read('{"title":"a\0b"}')]);
  });
  assert.deepEqual(result[0], { title: "Lärche 🗂" });
  assert.match(result[1], /UTF-8/);
  assert.match(result[2], /UTF-8/);
});

test("U03: changed data after a lost response needs a deliberate new save", async t => {
  const { page, open, project, items } = await astwerk(t);
  await open("dashboard");
  const url = `/api/projects/${project}/items`;
  const send = title => page.evaluate(async ({ url, title }) => {
    const { createOnce } = await import("/core.js");
    try { return (await createOnce("POST", url, { title, parent: null })).id; }
    catch (error) { return error.message; }
  }, { url, title });
  const resume = await interrupt(page, url);
  assert.match(await send("First"), /connection/i);
  await resume();
  assert.match(await send("Second"), /previous save/);
  assert.equal((await items()).some(entry => entry.title === "Second"), false);
  page.once("dialog", dialog => dialog.accept());
  assert.equal(typeof await send("Second"), "number");
  assert.equal(typeof await send("Third"), "number");
  assert.equal(typeof await send("First"), "number");
  assert.equal((await items()).filter(entry => /^(First|Second|Third)$/.test(entry.title)).length, 3);
});

test("U03: invalid requests leave no receipt and a changed file is never accepted as a matching attachment", async t => {
  const { page, call, open, project, items } = await astwerk(t);
  await open();
  const response = await page.evaluate(async project => {
    const { createOnce, api } = await import("/core.js");
    const url = "/api/projects/" + project;
    const invalid = await createOnce("POST", url + "/items", { title: "", parent: null }).catch(error => error.status);
    const file = value => api("POST", url + "/files?name=entry.txt&parent=root&request_id=synthetic", new Blob([value], { type: "text/plain" }));
    const first = await file("unchanged");
    const second = await file("replaced!").catch(error => error.status);
    return [invalid, sessionStorage.getItem("astwerk:unconfirmed"), first[0].id, second];
  }, project);
  assert.deepEqual(response.slice(0, 2), [400, null]);
  assert.equal(response[3], 409);
  assert.equal((await items()).filter(entry => entry.id === response[2] || entry.fileName === "entry.txt").length, 1);
  assert.equal((await call("GET", "/api/projects/" + project)).project.id, project);
});

for (const json of [true, false]) test("U03: a lost answer while importing " + (json ? "project JSON" : "a chat") + " does not duplicate a project", async t => {
  const { page, open, call } = await astwerk(t);
  await open();
  const url = json ? "/api/import" : "/api/projects/from-answer";
  const send = () => page.evaluate(async ({ json, url }) => {
    try {
      if (json) {
        const { importProject } = await import("/shell/add.js");
        // A project is content. A key, preview flag or revision in the file
        // is not a request from the current user.
        const exportData = { format: "astwerk", version: 1, project: { name: "Synthetic" },
          items: [], links: [], request_id: "copied", dry: true, expected_revision: 71 };
        await importProject(new File([JSON.stringify(exportData)], "test.astwerk.json"));
      } else {
        const { createOnce } = await import("/core.js");
        await createOnce("POST", url, { text: "# Chapter\n\nText", name: "Synthetic" });
      }
      return "ok";
    } catch (error) { return error.message; }
  }, { json, url });
  const count = async () => (await call("GET", "/api/projects")).filter(row => row.name === "Synthetic").length;
  const resume = await interrupt(page, url);
  assert.match(await send(), /connection/i);
  await resume();
  assert.equal(await count(), 1);
  await page.reload();
  await page.locator("#view > *:not(.waiting)").first().waitFor();
  assert.equal(await send(), "ok");
  assert.equal(await count(), 1);
  assert.equal(await send(), "ok");
  assert.equal(await count(), 2);
});

test("R02: a connected client cannot pass for the owner in authors, temporary entries, or the editor", async t => {
  const { page, open } = await astwerk(t);
  await open();
  const shown = await page.evaluate(async () => {
    const { author } = await import("/core.js"), { bringer } = await import("/rooms/temporary.js"), { byline } = await import("/entry/pane.js");
    return ["Du (MCP)", "You (MCP)", "Astwerk (MCP)", "Test (MCP)"].map(origin => {
      const div = document.createElement("div"), entry = { id: 8, origin, created: "2019-01-01T00:00:00.000Z" };
      div.innerHTML = byline(entry);
      return [origin, author(entry), bringer(origin), div.querySelector("b").textContent];
    });
  });
  for (const [origin, ...labels] of shown) assert.deepEqual(labels, [origin, origin, origin]);
});

async function saveTemplate(page, kind, id) {
  await page.evaluate(async ([kind, id]) => {
    await import("/contents/templates.js");
    void (await import("/core.js")).ACTIONS["template-save-" + kind]({ dataset: { id } });
  }, [kind, id]);
  await page.locator("#tpl-name").waitFor();
  if (kind === "project") await page.locator("#tpl-contents").check();
}

const confirmSave = async page => {
  await page.locator('#dialog [value="go"]').click();
  await page.waitForFunction(() => !document.querySelector("#dialog").open || document.querySelector("#dialog .error-box"));
};

for (const kind of ["project", "document"]) test("P01/U05: a template never keeps unseen " + kind + " content", async t => {
  const { page, open, call, project } = await astwerk(t);
  const entry = await call("POST", "/api/projects/" + project + "/items", { title: "Test", kind: "document", body: "old" });
  await open();
  await saveTemplate(page, kind, entry.id);
  await call("PATCH", "/api/items/" + entry.id, { body: "not yet reviewed", expected_revision: entry.item_revision });
  await confirmSave(page);
  assert.deepEqual(await call("GET", "/api/templates"), []);
  assert.ok(await page.locator("#dialog .error-box").isVisible());
});

test("U03/F01: a lost template response confirms the original and a proposed name keeps whole characters", async t => {
  const { page, open, call, project } = await astwerk(t);
  const title = "x".repeat(99) + "🔎y";
  const entry = await call("POST", "/api/projects/" + project + "/items", { title, kind: "document", body: "all" });
  await open();
  await saveTemplate(page, "document", entry.id);
  assert.equal(await page.locator("#tpl-name").inputValue(), title.slice(0, 99));
  const resume = await interrupt(page, "/api/templates");
  await confirmSave(page);
  await resume();
  const [created] = await call("GET", "/api/templates");
  await confirmSave(page);
  assert.ok(!await page.locator("#dialog").isVisible());
  assert.deepEqual(await call("GET", "/api/templates"), [created]);
});

test("U03: after a lost reply creating a topic in the library leaves one topic", async t => {
  const { page, open, call, project, items } = await astwerk(t);
  const url = "/api/projects/" + project + "/items";
  await call("POST", url, { kind: "source", title: "Reference" });
  await open();
  await page.locator('.zone > [data-key="sources"]').waitFor({ state: "attached" });
  await page.locator("#top [data-act=areas]").click();
  await page.locator('#menu [data-section="sources"], #menu [data-key="sources"]').click();
  await page.locator('.reading [data-lib="folder"]').click();
  await page.locator("#lib-name").fill("My folder");
  const resume = await interrupt(page, url);
  await confirmSave(page);
  await resume();
  await confirmSave(page);
  assert.ok(!await page.locator("#dialog").isVisible());
  assert.deepEqual((await items()).filter(item => item.title === "My folder").map(item => item.kind), ["topic"]);
});

test("UI-1/P01: a source selected for a project's structure cannot be renamed behind the dialog", async t => {
  const { page, open, call, project } = await astwerk(t);
  await open();
  await page.locator('#side [data-act="new-project"]').click();
  await page.locator("#np-name").fill("Copy structure");
  await page.locator("#np-structure").selectOption(String(project));
  const url = "/api/projects/" + project;
  await call("PATCH", url, { name: "Another purpose", expected_revision: (await call("GET", url + "/rev")).rev });
  await confirmSave(page);
  assert.equal((await call("GET", "/api/projects")).length, 1);
  assert.equal(await page.locator("#np-name").inputValue(), "Copy structure");
});
