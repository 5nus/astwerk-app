#!/usr/bin/env node
// astwerk [--data DIR] [--port N] [--demo]       Starts the local app on http://127.0.0.1:N, with --demo on an example of its own
// astwerk mcp [--data DIR] [--app NAME]          Serves an AI app over stdio, with the rights given to it at the board
// astwerk mcp [--data DIR] --review-project ID   Serves a companion that may only review one project
// astwerk export-markdown | import-markdown | backup | restore | rescue    See src/server/commands.mjs
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { dataFolder, openApp, serveApp } from "../src/server/app.mjs";

const { values, positionals: [mode = "app", ...rest] } = parseArgs({ allowPositionals: true,
  options: { data: { type: "string" }, port: { type: "string", default: "4317" }, demo: { type: "boolean" }, app: { type: "string" }, test: { type: "boolean" }, "review-project": { type: "string" },
    project: { type: "string" }, out: { type: "string" }, from: { type: "string" }, name: { type: "string" }, exact: { type: "boolean" }, "backup-dir": { type: "string" }, "allow-damaged": { type: "boolean" }, daily: { type: "boolean" } } });
const { data, port, demo, app, test, "review-project": review } = values;
const reviewProject = review === undefined ? null : Number(review);
const wrong = rest.length || (mode !== "mcp" && (app ?? review) !== undefined) || (review !== undefined && !(reviewProject > 0 && Number.isSafeInteger(reviewProject)));
if (wrong || !["app", "mcp"].includes(mode)) {
  const { runCommand } = await import("../src/server/commands.mjs");
  process.exit(await runCommand(wrong ? "" : mode, values));
}
if (mode === "mcp") serveApp(dataFolder(data), { app, test, reviewProject });
else {
  const real = process.env.ASTWERK_ENV === "production", start = { command: process.execPath, args: ["--disable-warning=ExperimentalWarning", fileURLToPath(import.meta.url)], env: real ? { ASTWERK_ENV: "production" } : {} };
  const { server, db, close } = openApp(dataFolder(data ?? (demo && !process.env.ASTWERK_DATA ? fileURLToPath(new URL("../.demo-data", import.meta.url)) : undefined)), { start, real, demo });
  server.listen(Number(port), "127.0.0.1", () => console.log(`Astwerk läuft auf http://127.0.0.1:${server.address().port}\nDaten: ${db.dir}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, close);
}
