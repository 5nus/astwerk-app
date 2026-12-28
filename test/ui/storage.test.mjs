import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { attach } from "../../src/server/capture.mjs";
import { openWorkspace } from "../../src/server/workspace.mjs";
import { openZip } from "../../src/server/zip-files.mjs";
import { zipWrite } from "../../src/server/zip.mjs";
import { astwerk, until } from "./page.mjs";

test("restore can be cancelled in preview and cannot be cancelled after committing it", async (t) => {
  const { page, call, base } = await astwerk(t);
  await call("POST", "/api/backups/create", {});
  await call("POST", "/api/projects", { name: "Added later" });
  const projects = () => call("GET", "/api/projects");
  const before = await projects();
  await page.goto(base + "/#/settings");
  const dialog = page.locator("#dialog[open]");
  const preview = async () => {
    await page.waitForSelector("[data-act=backup-restore]");
    assert.match(await page.locator(".backup-panel").innerText(), /learning progress.*AI connections.*backup location/i);
    await page.click("[data-act=backup-restore]");
    await dialog.locator('[value="go"]').click();
    await dialog.locator(".backup-projects").waitFor();
    assert.match(await dialog.innerText(), /Garden/);
    assert.match(await dialog.innerText(), /current learning progress.*unchanged/i);
    assert.doesNotMatch(await dialog.innerText(), /Added later/);
  };
  await preview();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await projects(), before);
  await preview();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/api/backups/restore", async route => { await gate; await route.continue(); });
  await dialog.locator('[value="go"]').click();
  try {
    assert.ok(await dialog.locator('[value="cancel"]').isDisabled());
    await page.keyboard.press("Escape");
    assert.ok(await dialog.isVisible());
  } finally { release(); }
  await dialog.waitFor({ state: "detached" });
  await until(async () => (await projects()).length === before.length - 1);
  assert.ok((await call("GET", "/api/backups")).backups.some(({ kind }) => kind === "before-restore"));
});

test("P10: the project menu warns before a partial ZIP and cancellation downloads nothing", async t => {
  const { page, open, app, project } = await astwerk(t);
  const db = openWorkspace(app.dir);
  try {
    const [entry] = attach(db, project, { name: "lost.pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4 missing") });
    fs.unlinkSync(path.join(db.files, entry.file));
  } finally { db.close(); }
  await open();
  const downloads = [];
  page.on("download", download => downloads.push(download));
  const dialog = page.locator("#dialog[open]");
  for (const action of ["export-project", "export-markdown"]) {
    await page.locator('#top [data-act="project-menu"]').click();
    await page.locator(`#menu [data-act="${action}"]`).click();
    await dialog.waitFor({ timeout: 3000 });
    assert.match(await dialog.innerText(), /lost.pdf/);
    assert.deepEqual(downloads, []);
    if (action === "export-project") {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    } else await dialog.locator('[value="go"]').click();
  }
  await until(() => downloads.length === 1);
  assert.match(downloads[0].suggestedFilename(), /UNVOLLSTAENDIG\.zip/);
  const zip = openZip(await downloads[0].path());
  try {
    assert.ok([...zip.entries.keys()].some(name => name.endsWith("FEHLENDE-DATEIEN.txt")));
    assert.ok(![...zip.entries.keys()].some(name => name.endsWith(".astwerk.json")));
  } finally { zip.close(); }
});

test("U03/X04: a ZIP retry after losing the final response creates only one project", async t => {
  const { open, page, call } = await astwerk(t);
  await open();
  const data = zipWrite([["Bäume.md", "# Bäume\n\nLärche"]]).toString("base64");
  const send = async (drop = false) => {
    const task = page.evaluate(async ({ data, drop }) => {
      const file = new File([Uint8Array.from(atob(data), value => value.charCodeAt(0))], "Baum.zip");
      // Replaying the request with route.fetch loses the Blob in WebKit.
      // Lose only the reply, after the server has committed the archive.
      const original = window.fetch;
      if (drop) window.fetch = async (...args) => {
        const response = await original(...args);
        const url = new URL(response.url);
        if (response.status === 200 && url.pathname === "/api/import/markdown" && url.searchParams.has("expected"))
          throw new TypeError("Connection lost after import");
        return response;
      };
      try { await (await import("/shell/add.js")).importFolder(file); return "ok"; }
      catch (error) { return error.message; }
      finally { window.fetch = original; }
    }, { data, drop });
    await page.locator('#dialog [value="go"]').click();
    return task;
  };
  assert.match(await send(true), /connection/i);
  assert.equal((await call("GET", "/api/projects")).length, 2, "the failed response followed a successful import");
  await open();
  assert.equal(await send(), "ok");
  assert.equal((await call("GET", "/api/projects")).length, 2);
  assert.equal(await send(), "ok");
  assert.equal((await call("GET", "/api/projects")).length, 3);
});

test("U03: an archive request id cannot be applied to different bytes or import options", async t => {
  const { page, base, open, call } = await astwerk(t);
  await open();
  const send = async (value, query = "") => {
    const response = await page.request.post(base + "/api/import/markdown?request_id=zip1&file=Test.zip" + query, {
      data: zipWrite([["Text.md", value]]), headers: { "content-type": "application/zip" },
    });
    return [response.status(), await response.json()];
  };
  const first = await send("same");
  assert.equal(first[0], 200);
  assert.deepEqual(await send("same"), first);
  assert.equal((await send("other"))[0], 409);
  assert.equal((await send("same", "&name=Other"))[0], 409);
  assert.equal((await call("GET", "/api/projects")).length, 2);
});

test("X04/P10: missing attachment requires a second decision and stays labelled incomplete", async t => {
  const { page, open, call, base } = await astwerk(t);
  await open();
  const data = zipWrite([["Main.md", '---\nastwerk_id: 1\nastwerk_file: "[[Anhänge/Missing.pdf]]"\n---\nContent']]);
  const send = async (value, query = "") => {
    const response = await page.request.post(base + "/api/import/markdown?file=Test.zip" + query, {
      data: value, headers: { "content-type": "application/zip" },
    });
    return [response.status(), await response.json()];
  };
  const [status, report] = await send(data, "&preview=1");
  assert.equal(status, 200);
  assert.equal(report.incomplete, true);
  assert.ok(report.confirmation);
  assert.equal((await send(data))[0], 409);
  const changed = zipWrite([["Main.md", '---\nastwerk_id: 1\nastwerk_file: "[[Anhänge/Missing.pdf]]"\n---\nOther content']]);
  assert.equal((await send(changed, "&confirmation=" + report.confirmation))[0], 409);
  const run = async answer => {
    const pending = page.evaluate(async data => {
      const file = new File([Uint8Array.from(atob(data), value => value.charCodeAt(0))], "Test.zip");
      await (await import("/shell/add.js")).importFolder(file);
    }, data.toString("base64"));
    await page.locator('#dialog [value="go"]').click();
    await page.locator('#dialog [role="alert"]').waitFor();
    assert.match(await page.locator("#dialog").innerText(), /Missing\.pdf/);
    await page.locator('#dialog [value="' + answer + '"]').click();
    return pending;
  };
  await run("cancel");
  assert.equal((await call("GET", "/api/projects")).length, 1);
  await run("go");
  const list = await call("GET", "/api/projects");
  assert.equal(list.length, 2);
  assert.equal(list.find(it => it.name === "Test").aiAccess, "none");
  assert.match(await page.locator("#toast").innerText(), /incomplete/i);
});
