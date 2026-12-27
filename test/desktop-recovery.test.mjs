import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { test } from "node:test";
import { createBackup } from "../src/server/backups.mjs";
import { attach } from "../src/server/capture.mjs";
import { addItem, deleteItem } from "../src/server/items.mjs";
import { project, createProject, trashProject } from "../src/server/projects.mjs";
import { openWorkspace } from "../src/server/workspace.mjs";
import { readingView } from "../src/desktop/reading.mjs";
import { recoverAtStartup } from "../src/desktop/recovery.mjs";

process.env.ASTWERK_ENV = "test";
async function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-start-")), dir = path.join(temp, "workspace"), target = path.join(temp, "other");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.mkdirSync(target);
  const db = openWorkspace(dir), { id } = createProject(db, "Garten");
  attach(db, id, { name: "bericht.pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4 copy") });
  const backup = await createBackup(dir);
  db.close();
  fs.writeFileSync(path.join(dir, "astwerk.db"), "damaged");
  let error;
  try { openWorkspace(dir).close(); } catch (problem) { error = problem; }
  assert.equal(error?.details?.recovery, "backup");
  return { dir, target, id, backup, error };
}

function choices(answers, folders) {
  const messages = [];
  return {
    messages,
    async showMessageBox(options) {
      messages.push(options);
      assert.equal(options.defaultId, 0);
      assert.equal(options.cancelId, 0);
      const answer = answers.shift();
      const response = options.buttons.findIndex(label => answer.test(label));
      assert.ok(response >= 0, JSON.stringify(options));
      return { response };
    },
    async showOpenDialog({ properties }) {
      assert.deepEqual(properties, ["openDirectory"]);
      const selected = folders.shift();
      return selected ? { canceled: false, filePaths: [selected] } : { canceled: true, filePaths: [] };
    },
  };
}

test("P12: desktop recovery requires a confirmed new folder and leaves damaged data alone", async t => {
  const { dir, target, backup, error, id } = await fixture(t);
  const dialog = choices([/Geprüfte Sicherung/, /Kopie erstellen/, /Kopie öffnen/], [target]);
  const result = await recoverAtStartup(dir, error, dialog);
  assert.equal(path.dirname(result.open), target);
  assert.ok(dialog.messages[0].detail.includes(backup.path));
  assert.ok(dialog.messages[1].detail.includes(result.open));
  assert.match(dialog.messages[1].detail, /Verbindungen.*Sicherungsort.*neu/);
  assert.equal(fs.readFileSync(path.join(dir, "astwerk.db"), "utf8"), "damaged");
  const copy = openWorkspace(result.open);
  try { assert.equal(project(copy, id).aiAccess, "none"); } finally { copy.close(); }
});

test("P12: no selection, cancellation or unrelated failure never writes a recovery copy", async t => {
  const { dir, target, error } = await fixture(t);
  for (const answers of [[/Schließen/], [/Geprüfte Sicherung/], [/Geprüfte Sicherung/, /Abbrechen/]]) {
    const dialog = choices(answers, answers.length === 2 ? [target] : []);
    assert.deepEqual(await recoverAtStartup(dir, error, dialog), {});
  }
  assert.equal(await recoverAtStartup(dir, new Error("unrelated"), choices([], [])), null);
  assert.deepEqual(fs.readdirSync(target), []);
});

test("P12: changed selection, damaged candidates and destination inside the original are refused", async t => {
  const { dir, target, backup, error } = await fixture(t);
  const inside = choices([/Geprüfte Sicherung/, /Kopie erstellen/], [dir]);
  await assert.rejects(recoverAtStartup(dir, error, inside), /außerhalb/);
  const dialog = choices([/Geprüfte Sicherung/, /Kopie erstellen/], [target]);
  const show = dialog.showMessageBox;
  dialog.showMessageBox = async options => {
    const answer = await show(options);
    if (dialog.messages.length === 2) fs.writeFileSync(path.join(backup.path, "manifest.json"), JSON.stringify({ ...backup.manifest, createdAt: "2020-01-01T00:00:00.000Z" }));
    return answer;
  };
  await assert.rejects(recoverAtStartup(dir, error, dialog), /geändert/);
  fs.writeFileSync(path.join(backup.path, "astwerk.db"), "broken");
  const bad = choices([/Sicherung wählen/], [backup.path]);
  await assert.rejects(recoverAtStartup(dir, error, bad), /beschädigt/);
  assert.deepEqual(fs.readdirSync(target), []);
});

test("P09: desktop rescue reads a healthy workspace on a full disk without using the broken backup", async t => {
  const { dir, target, backup, id } = await fixture(t);
  fs.copyFileSync(path.join(backup.path, "astwerk.db"), path.join(dir, "astwerk.db"));
  fs.writeFileSync(path.join(backup.path, "astwerk.db"), "broken");
  const dialog = choices([/Bestand retten/, /Kopie erstellen/, /Schließen/], [target]);
  assert.deepEqual(await recoverAtStartup(dir, Object.assign(new Error("full"), { code: "ENOSPC" }), dialog), {});
  const names = fs.readdirSync(target);
  assert.equal(names.length, 1);
  const copy = openWorkspace(path.join(target, names[0]));
  try { assert.equal(project(copy, id).name, "Garten"); } finally { copy.close(); }
});

test("P09: the native read-only choice works without a target folder and never starts a rescue on its own", async t => {
  const { dir, target, backup } = await fixture(t);
  fs.copyFileSync(path.join(backup.path, "astwerk.db"), path.join(dir, "astwerk.db"));
  const dialog = choices([/Nur lesen/], []);
  assert.deepEqual(await recoverAtStartup(dir, { status: 507 }, dialog), { readOnly: true });
  assert.equal(dialog.messages.length, 1);
  assert.ok(dialog.messages[0].buttons.every(text => text.length < 24), "five choices must fit together on a small screen");
  assert.deepEqual(fs.readdirSync(target), []);
});

test("P09: the emergency reader only returns escaped, current project text and makes no files", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-reading-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = openWorkspace(dir), first = createProject(db, "<Garten>"), second = createProject(db, "Anderes Projekt");
  const body = "Zweig".repeat(9000) + " 🌿 <script>offline</script>";
  const note = addItem(db, first.id, { title: "Notiz & Idee", body });
  const deleted = addItem(db, first.id, { title: "Weg" });
  deleteItem(db, deleted.id);
  const other = addItem(db, second.id, { title: "Privat" });
  const trash = createProject(db, "Papierkorb");
  trashProject(db, trash.id);
  for (let i = 0; i < 50; i++) addItem(db, first.id, { title: "Eintrag " + i });
  db.close();
  const before = fs.readdirSync(dir, { recursive: true }), file = path.join(dir, "astwerk.db"), bytes = fs.readFileSync(file);
  const reader = readingView(dir);
  t.after(reader.close);
  const get = (path, options) => reader.handle(new Request("astwerk://app" + path, options));
  const index = await get("/");
  assert.equal(index.status, 200);
  assert.equal(index.headers.get("cache-control"), "no-store");
  assert.match(index.headers.get("content-security-policy"), /default-src 'none'/);
  const projects = await index.text();
  assert.match(projects, /&lt;Garten&gt;/);
  assert.ok(!projects.includes("/project/" + trash.id));
  const url = "/project/" + first.id, list = await (await get(url)).text();
  assert.match(list, /Notiz &amp; Idee/);
  assert.ok(!list.includes("Privat") && !list.includes("Weg") && !list.includes("Eintrag 49"));
  assert.match(await (await get(list.match(/href="([^"]+)">Weitere anzeigen/)[1])).text(), /Eintrag 49/);
  const detail = await (await get(url + "/item/" + note.id)).text();
  assert.ok(detail.includes(body.replaceAll("<", "&lt;").replaceAll(">", "&gt;")));
  assert.ok(!detail.includes("<script>"));
  for (const target of ["/api/projects", "/api/connect", "/project/" + trash.id, "/?after=1&after=2", url + "/item/" + deleted.id, url + "/item/" + other.id])
    assert.equal((await get(target)).status, 404, target);
  assert.equal((await get("/", { method: "POST" })).status, 405);
  assert.equal((await get("/", { headers: { Origin: "https://example.invalid" } })).status, 403);
  assert.deepEqual(fs.readdirSync(dir, { recursive: true }), before);
  assert.deepEqual(fs.readFileSync(file), bytes);
  const changed = openWorkspace(dir);
  createProject(changed, "Neuer Bestand");
  changed.close();
  const stale = await get("/");
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /geändert/);
});

test("P09: a pending WAL must never appear as an outdated readable workspace", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "astwerk-pending-"));
  const db = openWorkspace(dir), reader = readingView(dir);
  t.after(() => { reader.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.sql.exec("PRAGMA wal_autocheckpoint=0");
  createProject(db, "Nur im Journal");
  const file = path.join(dir, "astwerk.db-wal"), before = fs.readFileSync(file);
  assert.ok(before.length);
  const result = await reader.handle(new Request("astwerk://app/"));
  assert.equal(result.status, 409);
  assert.match(await result.text(), /offenes Journal/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test("P12/X04: a manually chosen damaged backup needs an explicit partial copy and names missing files", async t => {
  const { dir, target, backup, error } = await fixture(t);
  const missing = backup.manifest.files[0];
  fs.unlinkSync(path.join(backup.path, "files", missing.sha256));
  const choose = [/Sicherung wählen/, /Teilkopie erstellen/, /Schließen/];
  const cancelled = choices([choose[0], /Abbrechen/], [backup.path, target]);
  await recoverAtStartup(dir, error, cancelled);
  assert.deepEqual(fs.readdirSync(target), []);
  const dialog = choices(choose, [backup.path, target]);
  await recoverAtStartup(dir, error, dialog);
  assert.match(dialog.messages[1].detail, /bericht.pdf/);
  assert.match(dialog.messages[2].message, /unvollständig/);
  const destination = path.join(target, fs.readdirSync(target)[0]);
  assert.match(fs.readFileSync(path.join(destination, "FEHLENDE-DATEIEN.txt"), "utf8"), /bericht.pdf/);
  assert.equal(fs.readFileSync(path.join(dir, "astwerk.db"), "utf8"), "damaged");
  const restored = openWorkspace(destination);
  try { assert.equal(restored.get("SELECT count(*) AS n FROM items").n, 1); } finally { restored.close(); }
});

test("X04: no additional loss or substitution is allowed after confirming a partial copy", async t => {
  const { dir, target, backup, error } = await fixture(t);
  const file = path.join(backup.path, "files", backup.manifest.files[0].sha256), bytes = fs.readFileSync(file);
  fs.unlinkSync(file);
  const dialog = choices([/Sicherung wählen/, /Teilkopie erstellen/], [backup.path, target]);
  const show = dialog.showMessageBox;
  dialog.showMessageBox = async options => {
    const answer = await show(options);
    if (dialog.messages.length === 2) fs.writeFileSync(file, bytes);
    return answer;
  };
  await assert.rejects(recoverAtStartup(dir, error, dialog), /geändert/);
  assert.deepEqual(fs.readdirSync(target), []);
});
