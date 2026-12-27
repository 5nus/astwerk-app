#!/usr/bin/env node
// Sends wrong but well-formed requests to every write route: node tools/fuzz.mjs ROOT
// A caller's mistake must be answered with 4xx. Every 5xx, and every answer that
// shows the database's own words, is a defect.
import { startInstance } from "./instance.mjs";
import { hash } from "node:crypto";
const app = await startInstance(process.argv[2]);
const shadow = { toString: "x" };
const wrong = [null, [], "x", 5, -1, 1.5, true, {}, "", "a".repeat(600), 1e20, [null], [{}], { a: null }, shadow];
const bodies = (fields) => [null, [], "x", 7, {}, ...fields.flatMap((name) => wrong.map((value) => ({ [name]: value }))),
  ...fields.flatMap((name) => wrong.map((value) => ({ title: "T", name: "N", kind: "note", text: "x", body: "b", previous: {}, expected_revision: 1, [name]: value })))];
const routes = [
  ["POST", "/api/projects", ["name", "template", "topicsFrom", "templateId"]],
  ["POST", "/api/projects/from-answer", ["text", "name", "origin", "dry"]],
  ["POST", "/api/clips", ["project", "title", "body", "url", "image", "parent", "first"]],
  ["PATCH", "/api/projects/1", ["name", "aiAccess", "expected_revision"]],
  ["POST", "/api/projects/1/items", ["title", "body", "kind", "status", "parent", "url", "links", "bibliography", "metadata", "certainty", "successor", "origin", "review", "templateId"]],
  ["PATCH", "/api/items/1", ["title", "body", "kind", "status", "parent", "url", "bibliography", "metadata", "certainty", "successor", "previous", "expected_revision"]],
  ["POST", "/api/projects/1/include", ["source", "source_project", "source_revision", "parent", "expected_revision", "request_id"]],
  ["POST", "/api/projects/1/capture", ["text", "parent", "origin", "dry"]],
  ["PUT", "/api/projects/1/scratchpad", ["body", "previous"]],
  ["POST", "/api/projects/1/temporary", ["title", "body", "url", "expiresAt", "expiresInMinutes"]],
  ["POST", "/api/projects/1/review", ["ids", "expected_revision"]],
  ["POST", "/api/links", ["from", "to", "relation"]],
  ["POST", "/api/restore", ["token"]],
  ["PUT", "/api/projects/1/todos", ["operations", "expected_revision"]],
  ["PUT", "/api/projects/1/order", ["ids", "parent", "topicsOnly", "expected_revision"]],
  ["PUT", "/api/projects/1/place", ["ids", "parent", "expected_revision"]],
  ["PUT", "/api/projects/1/inbox", ["moves", "expected_revision"]],
  ["POST", "/api/projects/1/merge", ["source", "target", "title", "status", "references", "expected_revision"]],
  ["POST", "/api/projects/1/undo", ["undo_token", "related"]],
  ["PUT", "/api/projects/1/evidence", ["sources", "to", "expected_revision"]],
  ["PUT", "/api/projects/1/context/vision", ["vision", "confirmed", "expected_revision"]],
  ["PUT", "/api/workspace/layout", ["root", "folders", "revision", "layout", "expected_revision"]],
  ["POST", "/api/templates", ["kind", "item", "project", "name", "contents", "expected_revision", "request_id"]],
  ["PATCH", "/api/templates/1", ["name", "expected_revision"]],
  ["POST", "/api/import", ["format", "version", "items", "links", "files", "project", "todos"]],
  ["PUT", "/api/projects/1/learning/card", ["card", "item", "grade", "id"]], ["PUT", "/api/projects/1/learning/read", ["item", "id", "ids"]],
  ["PUT", "/api/projects/1/learning/reset", ["item", "ids"]], ["PUT", "/api/projects/1/learning/import", ["cards", "read", "format"]],
  ["POST", "/api/projects/1/sources/export?format=bibtex", ["ids"]],
  ["POST", "/api/projects/1/review-request", ["expected_revision", "action"]],
  ["POST", "/api/connect/app", ["app"]], ["POST", "/api/connect/requests/1", ["allow", "projects", "write"]], ["PATCH", "/api/connect/grants/1", ["projects", "write"]],
  ["POST", "/api/projects/1/temporary/1/keep", ["parent", "kind", "title", "revision"]],
];
const gets = ["search?q=%00", "search?q=x&within=abc", "search?limit=-5&q=a", "search?kind=zz&q=a", "history?limit=abc", "history?since=foo", "history/abc", "history/999", "history/items/99", "history/changes?op=x", "journal?limit=x&before=y",
  "context/activity?limit=0", "context/activity?since=2026-99-99", "context/vision?version=77", "diary/entry?day=x", "diary/development?within=x", "sources/export?format=z", "sources/export?format=bibtex&ids=a,b", "briefing?focus=x", "briefing?focus=999", "elsewhere?q=", "export", "learning", "inbox"].map((path) => `/api/projects/1/${path}`)
  .concat(["/api/items/1/preview?width=x&page=-1", "/api/items/1/text", "/api/items/1/document?sheet=x", "/api/items/1/search?q=", "/api/items/1/layer?page=x", "/api/items/1/source", "/api/references?ids=a,b", `/files/${"a".repeat(64)}`, "/api/workspace/skills?full=1"]);
const found = new Map();
const note = (label, { status, body }) => {
  const text = JSON.stringify(body);
  if (status < 500 && !/constraint|SQLITE|Cannot read|is not a function|undefined/i.test(text)) return;
  const key = `${label} ${status} ${/constraint/i.test(text) ? "constraint" : ""}`;
  found.set(key, (found.get(key) ?? 0) + 1);
};
try {
  await app.call("POST", "/api/projects", { name: "P" });
  await app.call("POST", "/api/projects/1/items", { title: "A", kind: "note", parent: null });
  await app.call("POST", "/api/projects/1/items", { title: "B", kind: "note", parent: null });
  const { body: task } = await app.call("POST", "/api/projects/1/items", { title: "Task", kind: "task", parent: null });
  if (!Number.isSafeInteger(task.id)) throw new Error("Missing task for folder checks");
  let sent = 0;
  // The mixed corpus also includes valid inputs. For known-invalid cases check
  // both the contract and the absence of side effects with a current revision.
  const snapshot = async () => {
    const { body: { project, items, links, todos } } = await app.call("GET", "/api/projects/1");
    const { body: { revision, items: temp } } = await app.call("GET", "/api/projects/1/temporary");
    return { rev: project.rev, items, links, todos, revision, temp, templates: (await app.call("GET", "/api/templates")).body, layout: (await app.call("GET", "/api/workspace/layout")).body, projects: (await app.call("GET", "/api/projects")).body };
  };
  const rev = (await snapshot()).rev;
  const pdf = Buffer.from("%PDF-1.4 example"), file = hash("sha256", pdf);
  const attached = { file, fileName: "test.pdf", mime: "application/pdf" };
  const input = (entry = {}, extra = {}) => ["/api/import", { format: "astwerk", version: 1, project: { name: "Test" },
    items: [{ id: 1, title: "Test", ...entry }], links: [], files: entry.file === file ? { [file]: pdf.toString("base64") } : {}, ...extra }];
  const folder = { op: "create_folder", folder: "f-ok", name: "Good", container: null };
  const invalidPut = async (url, build) => {
    sent++;
    const before = await snapshot(), body = build(before);
    const answer = await app.call("PUT", url, body);
    const changed = JSON.stringify(await snapshot()) !== JSON.stringify(before);
    if (!rejected(answer, changed)) noteInvalid(url, body, answer, changed);
  };
  const rejected = ({ status, body }, changed) => status === 400 && body?.code === "INVALID_INPUT" &&
    body.action === "correct_input" && typeof body.error === "string" && body.error && body.error === body.message && !changed;
  const noteInvalid = (url, body, answer, changed) => found.set(`Invalid input accepted, misreported or persisted: ${url} ${answer.status} changed=${changed} ${JSON.stringify(body)}`, 1);
  for (const [url, body] of [
    ...[null, "1", [false], []].map(ids => ["/api/projects/1/review", { ids, expected_revision: rev }]),
    ...[{ body: null }, { title: 5 }, { parent: 99 }, { kind: "quark" }, { id: -1 }, { id: 1, parent: 1 },
      { body: shadow }, { fileName: [] }, { mime: shadow }, { title: shadow, file: "missing" },
      { ...attached, fileName: [] }, { ...attached, mime: {} }, { ...attached, mime: "a\0b" },
      { ...attached, fileName: "test\ud800" }, { file: 7 }, { position: -1 }, { review: "false" }, { metadata: [{ name: "a", value: "\ud800" }] },
    ].map(fields => input(fields)),
    ...[{ project: [] }, { project: { name: "\0" } }, { project: { archived: "false" } }, { files: [] },
      { files: { [file]: shadow } }, { files: { [file]: [pdf.toString("base64")] } }, { links: [null] },
    ].map(extra => input({}, extra)),
    input(attached, { files: { [file]: [pdf.toString("base64")] } }),
    ...[{ name: "a\ud800b" }, { name: "a\0b" }, { contents: "yes" }, { kind: "other" }, { kind: ["document"] }, { expected_revision: [] }].map(patch =>
      ["/api/templates", { project: 1, kind: "project", contents: true, name: "Template", expected_revision: rev, ...patch }]),
    ["/api/projects/1/temporary", { body: "test", expiresAt: shadow }],
    ["/api/projects/1/temporary", { body: "test", expiresInMinutes: null }],
    ["/api/projects/from-answer", { text: "# Good", origin: shadow }],
    ["/api/clips", { project: null, first: "First", title: "Test", body: "before\0after", parent: null }],
    ["/api/clips", { project: [1], title: "Test", body: "wrong project", parent: null }],
    ["/api/projects/1/items", { title: "Test", body: "before\0after" }],
  ]) {
    sent++;
    const before = await snapshot();
    const answer = await app.call("POST", url, body);
    const changed = JSON.stringify(await snapshot()) !== JSON.stringify(before);
    if (!rejected(answer, changed)) noteInvalid(url, body, answer, changed);
  }
  for (const fields of [{ name: "a\0b" }, { name: "\ud800" }, { name: 7 }, { name: shadow }, { name: "n".repeat(501) },
    { folder: "a\0b" }, { folder: "?" }, { folder: [] }, { position: shadow }, { position: -1 }, { position: 1.5 }]) {
    await invalidPut("/api/projects/1/todos", state => ({ operations: [{ ...folder, folder: "bad-" + state.rev, ...fields }], expected_revision: state.rev }));
  }
  for (const op of [
    ...[null, undefined, {}, shadow, "f", [5], ["f-ok", "f-ok"]].map(folders => ({ op: "file_task", id: task.id, folders })),
    ...[null, undefined, {}, shadow, "f", [1], [1, 1], ["1"]].map(topics => ({ op: "assign_task", id: task.id, topics, add_only: true })),
    { op: "assign_task", id: task.id, topics: [] },
  ]) await invalidPut("/api/projects/1/todos", state => ({ operations: [folder, op], expected_revision: state.rev }));
  for (const fields of [{ key: shadow }, { name: "a\0b" }, { name: "\ud800" }, { color: ["blue"] }, { color: shadow }, { open: "false" }]) {
    await invalidPut("/api/workspace/layout", state => ({ expected_revision: state.layout.revision, root: ["f-ok"],
      folders: [{ key: "f-ok", name: "Good", children: ["p-1"], color: "blue", open: true, ...fields }] }));
  }
  for (const [method, url, fields] of routes) for (const body of bodies(fields)) {
    sent++;
    const answer = await app.call(method, url, body);
    const [name, value] = body && typeof body === "object" && !Array.isArray(body) ? Object.entries(body).at(-1) ?? ["{}"] : ["body", body];
    note(`${method} ${url} ${name}=${JSON.stringify(value)?.slice(0, 24)}`, answer);
  }
  for (const url of gets) { sent++; note(`GET ${url}`, await app.call("GET", url)); }
  console.log(`${sent} requests, ${found.size} defects`);
  for (const [key, count] of found) console.log(` ${key} (${count})`);
  process.exitCode = found.size ? 1 : 0;
} finally { await app.stop(); }
