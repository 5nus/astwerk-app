#!/usr/bin/env node
// assistant-request.mjs DIR codex|claude   Lets that program ask to become the project assistant of the board in DIR
import { serveRequests } from "../src/server/assistant-request.mjs";

const [dir, provider] = process.argv.slice(2);
if (!dir || !["codex", "claude"].includes(provider)) {
  console.error("Aufruf: assistant-request.mjs ORDNER codex|claude");
  process.exit(2);
}
serveRequests(dir, provider);
