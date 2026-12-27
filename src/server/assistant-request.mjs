// A small MCP server of its own, through which Codex or Claude Code can ask to
// become the project assistant. It only leaves a request that the person has
// to confirm in Astwerk, and tells nothing about the board.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { MODEL } from "./assistant-programs.mjs";
import { choice, object, problemsOf, string } from "./schema.mjs";
import { openWorkspace } from "./workspace.mjs";

const VALID = 10 * 60_000;
const TOOL = { name: "request_project_assistant", title: "Projektassistent in Astwerk werden",
  description: "Only on explicit user request to become Astwerk Projektassistent. Request confirmation in Astwerk. Does not grant access. Omit project to use the open project. Omit model unless the user requested an exact model ID.",
  inputSchema: object({ project: { ...string(200), description: "Exact project name, if specified" }, model: { ...string(128), description: "Optional exact CLI model ID" }, mode: { ...choice("agent", "chatbot"), default: "agent" } }, []),
  annotations: { destructiveHint: false, openWorldHint: false } };

/** Each program can have one open request. Answers whether this one was left. */
function leaveRequest(dir, provider, input) {
  const { project = "", model = "", mode = "agent" } = input, now = Date.now();
  if (problemsOf(TOOL.inputSchema, input) || /[\p{Cc}\p{Cf}]/u.test(project) || (model && !MODEL.test(model)) || !fs.existsSync(path.join(dir, "astwerk.db"))) throw new Error("Invalid request");
  const db = openWorkspace(dir);
  try {
    return db.write(() => {
      db.run("DELETE FROM assistant_requests WHERE expires <= ?", now);
      return db.run("INSERT OR IGNORE INTO assistant_requests (provider, id, project, model, mode, expires) VALUES (?, ?, ?, ?, ?, ?)", provider, randomUUID(), project.trim(), model, mode, now + VALID).changes;
    });
  } finally { db.close(); }
}

/** Serves the program that started this process, for the data folder `dir`. */
export const serveRequests = (dir, provider) => serveStdio(() => {
  const server = new Server({ name: "astwerk-assistant", version: "1.0.0" }, { capabilities: { tools: {} } }), say = (text, isError = false) => ({ content: [{ type: "text", text }], isError });
  server.setRequestHandler("tools/list", () => ({ tools: [TOOL] }));
  server.setRequestHandler("tools/call", ({ params: { name, arguments: input = {} } }) => {
    try {
      if (name !== TOOL.name) throw new Error("Unknown tool");
      return say(leaveRequest(dir, provider, input) ? "Anfrage gesendet. Bitte innerhalb von zehn Minuten in Astwerk bestätigen. Noch kein Zugriff erteilt." : "Es liegt bereits eine Anfrage vor. Bitte zuerst in Astwerk prüfen.");
    } catch { return say("Anfrage nicht möglich. Astwerk öffnen und Projektname oder Modell prüfen.", true); }
  });
  return server;
});
