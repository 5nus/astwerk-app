import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { astwerk } from "./page.mjs";

/** Let another client change this temporary project while the person stays on the board. */
export async function mapProject(t, options) {
  const app = await astwerk(t, options), { base, project, call, items } = app, url = `/api/projects/${project}`;
  const add = async (kind, title, parent = null, status) => (await call("POST", url + "/items", { kind, title, parent, status })).id;
  const link = (from, to) => call("POST", "/api/links", { from, to, relation: "relates" });
  const rev = async () => (await call("GET", url + "/rev")).rev;
  const file = async operations => call("PUT", url + "/todos", { operations, expected_revision: await rev() });
  const erase = async id => call("DELETE", `/api/items/${id}?expected_revision=${await rev()}`);
  const ai = async (kind, title, parent) => {
    const client = new Client({ name: "Helper", version: "1" }), transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"));
    await client.connect(transport);
    try {
      const result = await client.callTool({ name: "add_items", arguments: { project, items: [{ kind, title, parent }] } });
      assert.ok(!result.isError, result.content[0].text);
    } finally { await transport.terminateSession(); await client.close(); }
    return (await items()).find(entry => entry.title === title);
  };
  return { ...app, add, link, rev, file, erase, ai };
}
