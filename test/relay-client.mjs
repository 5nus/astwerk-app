// An independent ChatGPT stand-in. No calls to chatgpt.com. Exercise the
// published metadata and real OAuth redirects, then the official MCP client.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
const challenge = (text) => createHash("sha256").update(text).digest("base64url");
const random = () => randomBytes(32).toString("base64url");
export const post = (url, body, bearer) => fetch(url, { method: "POST", headers: { "content-type": "application/json",
  ...(bearer && { authorization: "Bearer " + bearer }) }, body: JSON.stringify(body) });
const form = (url, params, headers) => fetch(url, { method: "POST", headers, redirect: "manual", body: new URLSearchParams(params) });

export async function register(base) {
  const challenge = await fetch(base + "/mcp");
  assert.equal(challenge.status, 401);
  const address = challenge.headers.get("www-authenticate").match(/resource_metadata="([^"]+)"/)[1];
  const protectedResource = await (await fetch(address)).json();
  assert.equal(protectedResource.resource, base + "/mcp");
  assert.deepEqual(protectedResource.authorization_servers, [base]);
  const metadata = await (await fetch(base + "/.well-known/oauth-authorization-server")).json();
  assert.ok(metadata.authorization_response_iss_parameter_supported);
  const issued = await post(metadata.registration_endpoint, { redirect_uris: [redirect_uri], token_endpoint_auth_method: "none" });
  assert.equal(issued.status, 201);
  return (await issued.json()).client_id;
}

export function oauth(base, client_id, scope = "astwerk:read astwerk:write") {
  const state = random(), code_verifier = random(), resource = base + "/mcp";
  const request = { client_id, state, resource, redirect_uri, scope, response_type: "code", code_challenge_method: "S256", code_challenge: challenge(code_verifier) };
  const url = base + "/authorize?" + new URLSearchParams(request);
  async function begin() {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const id = (await response.text()).match(/name="id" value="([\w-]+)"/)[1];
    return (code, action = "approve", headers = {}) => form(base + "/approve", { id, action, code }, { origin: base, cookie, ...headers });
  }
  function callback(location) {
    const url = new URL(location);
    assert.equal(url.origin + url.pathname, redirect_uri);
    assert.equal(url.searchParams.get("iss"), base);
    assert.equal(url.searchParams.get("state"), state);
    assert.ok(url.searchParams.has("code"));
    return url.searchParams.get("code");
  }
  const exchange = (code, extra) => form(base + "/token", { grant_type: "authorization_code", client_id, code, code_verifier, resource, redirect_uri, ...extra });
  async function authorize(pairing) {
    const approved = await (await begin())(pairing);
    assert.equal(approved.status, 303);
    const response = await exchange(callback(approved.headers.get("location")));
    assert.equal(response.status, 200);
    return response.json();
  }
  const refresh = (refresh_token, extra) => form(base + "/token", { grant_type: "refresh_token", client_id, resource, refresh_token, ...extra });
  const revoke = (token) => form(base + "/revoke", { client_id, token });
  return { url, begin, callback, exchange, authorize, refresh, revoke };
}

export async function chat(t, base, access) {
  const client = new Client({ name: "ChatGPT test client", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), { requestInit: { headers: { authorization: "Bearer " + access } } });
  await client.connect(transport);
  t?.after(() => client.close());
  /** ChatGPT gives each conversation a number and names it with every call. */
  const call = (name, args = {}, conversation) => client.callTool({ name, arguments: args, ...(conversation && { _meta: { "openai/session": conversation } }) });
  const use = async (...args) => {
    const result = await call(...args);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  return { close: () => client.close(), list: () => use("list_projects"), call, use, tools: async () => (await client.listTools()).tools.map(({ name }) => name) };
}
