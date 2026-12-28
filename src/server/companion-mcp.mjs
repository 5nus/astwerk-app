// A private pipe to this installation. The model never gets the pipe, the
// folder, the snapshot, the run id or a choice of tools.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { object, problemsOf } from "./schema.mjs";

const PROGRAM = fileURLToPath(new URL("../../bin/astwerk.mjs", import.meta.url));
const TOOLS = ["begin_project_review", "fail_project_review", "submit_project_review"];
export class Stop extends Error {}

export async function reviewLink({ data, project }, signal) {
  const child = spawn(process.execPath, [PROGRAM, "mcp", "--data", data, "--review-project", String(project)], {
    stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  const waiting = new Map(), close = () => {
    for (const { reject } of waiting.values()) reject(new Stop("scope"));
    waiting.clear();
    child.stdin.destroy();
    child.kill();
    signal.removeEventListener("abort", close);
  };
  child.on("error", close).once("exit", close);
  child.stdin.on("error", close);
  signal.addEventListener("abort", close, { once: true });
  createInterface({ input: child.stdout }).on("line", line => {
    let reply;
    try { reply = JSON.parse(line); } catch { return close(); }
    const receiving = waiting.get(reply?.id);
    if (!receiving) return;
    if (reply.error || reply.jsonrpc !== "2.0") return close();
    receiving.resolve(reply.result);
  });
  let id = 0;
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  async function request(method, params = {}) {
    if (!child.stdin.writable || signal.aborted) throw new Stop("scope");
    const number = ++id, reply = Promise.withResolvers(), timer = setTimeout(close, 15_000);
    waiting.set(number, reply);
    try { send({ id: number, method, params }); return await reply.promise; }
    finally { clearTimeout(timer); waiting.delete(number); }
  }
  try {
    const hello = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Astwerk Companion", version: "1" } });
    if (hello?.serverInfo?.name !== "astwerk" || hello.capabilities?.resources || hello.capabilities?.prompts) throw new Stop("scope");
    send({ method: "notifications/initialized" });
    const { tools, nextCursor } = await request("tools/list");
    if (nextCursor || tools.length !== TOOLS.length || !TOOLS.every(tool => tools.some(({ name }) => name === tool))) throw new Stop("scope");
    const { assessment, suggestions, vision_check: check } = tools.find(tool => tool.name === TOOLS[2]).inputSchema.properties;
    if (!assessment || !suggestions || !check?.properties?.vision_key) throw new Stop("scope");
    const { reference, approach, result, aligned } = check.properties;
    const shape = object({ assessment, suggestions }), withVision = object({ assessment, suggestions, vision_check: object({ reference, approach, result, aligned }) });
    async function call(name, args) {
      const result = await request("tools/call", { name, arguments: { ...args, project } });
      if (result.isError) {
        const code = result.structuredContent?.error?.code;
        throw new Stop(code === "PERMISSION_DENIED" ? "permission" : code === "INVALID_INPUT" ? "invalid" : "conflict");
      }
      // What the server adds for an application that works by itself is no part of the data.
      const { from_astwerk: _, ...answer } = JSON.parse(result.content[0].text);
      return answer;
    }
    return {
      close, begin: args => call(TOOLS[0], args),
      fail: (run, failure) => call(TOOLS[1], { run, failure }),
      submit: ({ run, revision, snapshot, limit, automatic_tasks, vision_key }, answer, model) => {
        if (problemsOf(vision_key ? withVision : shape, answer) || answer.suggestions.length > limit || (!automatic_tasks && answer.suggestions.some(item => item.create))) throw new Stop("invalid");
        return call(TOOLS[2], { run, expected_revision: revision, snapshot, assessment: answer.assessment, suggestions: answer.suggestions, model,
          ...(vision_key && { vision_check: { ...answer.vision_check, vision_key } }) });
      },
    };
  } catch { close(); throw new Stop("scope"); }
}
