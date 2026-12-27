#!/usr/bin/env node
// Same requests, same data, two versions: node tools/bench.mjs ROOT [ROOT…]
// Measures start-up and the API with projects of 1,000 and 5,000 entries.
// Run it alone. p50 and p95 over the given number of requests, in milliseconds.
import fs from "node:fs";
import path from "node:path";
import { startInstance } from "./instance.mjs";

const WORDS = "Netz Wärme Speicher Quelle Kosten Stadt Wasser Plan Prüfung Archiv Karte Modell Risiko Gebäude Messung Bericht".split(" ");
function project(size) {
  let seed = 631;
  const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const words = (n) => Array.from({ length: n }, () => WORDS[next(WORDS.length)]).join(" ");
  const topics = Math.round(size * 0.06);
  const items = Array.from({ length: size }, (_, index) => {
    const id = index + 1, topic = id <= topics;
    return { id, kind: topic ? "topic" : ["note", "source", "task", "finding", "question"][next(5)], title: `${words(3)} ${id}`, body: topic ? "" : words(80),
      parent: id <= 8 ? null : 1 + next(topic ? id - 1 : topics) };
  });
  const links = [];
  for (let from = topics + 1; from < size; from += 4) links.push({ from, to: from + 1, relation: "relates" });
  return { format: "astwerk", version: 1, project: { name: `Messung ${size}` }, items, links };
}
const stats = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q) => Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(2));
  return { p50: at(0.5), p95: at(0.95), n: values.length };
};
async function repeat(count, fn) {
  const times = [];
  for (let i = 0; i < count; i++) { const start = performance.now(); await fn(i); times.push(performance.now() - start); }
  return stats(times);
}

const results = {};
for (const root of process.argv.slice(2)) {
  const result = results[path.resolve(root)] = {};
  const starts = [];
  for (let i = 0; i < 7; i++) { const instance = await startInstance(root); starts.push(instance.startMs); await instance.stop(); }
  result.start = stats(starts);
  for (const size of [1000, 5000]) {
    const app = await startInstance(root);
    try {
      const ok = async (...args) => { const r = await app.call(...args); if (r.status !== 200) throw new Error(`${args[0]} ${args[1]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
      const started = performance.now();
      const { id } = await ok("POST", "/api/import", project(size));
      const out = result[size] = { importMs: Math.round(performance.now() - started) };
      const { items } = await ok("GET", `/api/projects/${id}`);
      const notes = items.filter((item) => item.kind === "note");
      const dbSize = () => ["astwerk.db", "astwerk.db-wal"].reduce((sum, name) => sum + (fs.statSync(path.join(app.dir, name), { throwIfNoEntry: false })?.size ?? 0), 0);
      const edit = async (item, body) => { await ok("PATCH", `/api/items/${item.id}`, { body, previous: { body: item.body } }); item.body = body; };
      for (let i = 0; i < 5; i++) await edit(notes[100 + i], "warm");
      out.save = await repeat(60, (i) => edit(notes[i], `Neuer Text ${i}`));
      const before = dbSize();
      out.create = await repeat(40, (i) => ok("POST", `/api/projects/${id}/items`, { title: `Neu ${i}`, kind: "note", parent: null }));
      out.kibPerCreate = Math.round((dbSize() - before) / 40 / 1024);
      if (size === 1000) {
        for (let i = 0; i < 1500; i++) await edit(notes[i % notes.length], `Stand ${i}`);
        out.typeAfter1500Versions = await repeat(60, (i) => edit(notes[5], `Weiter getippt ${i}`));
      }
      out.board = await repeat(30, () => ok("GET", `/api/projects/${id}`));
      out.rev = await repeat(100, () => ok("GET", `/api/projects/${id}/rev`));
      out.projects = await repeat(50, () => ok("GET", "/api/projects"));
      out.search = await repeat(40, (i) => ok("GET", `/api/projects/${id}/search?q=${encodeURIComponent(WORDS[i % WORDS.length])}`));
      out.briefing = await repeat(15, () => ok("GET", `/api/projects/${id}/briefing`));
    } finally { await app.stop(); }
  }
}
console.log(JSON.stringify(results, null, 1));
