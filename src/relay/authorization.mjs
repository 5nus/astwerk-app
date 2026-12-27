// One authorization belongs to one installation. Neither a client_id shared by
// many ChatGPT users nor a name supplied in an MCP request identifies a device.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
export const random = () => randomBytes(32).toString("base64url");
const hash = (value) => createHash("sha256").update(value).digest("base64url");
const MINUTE = 60_000, ACCESS = 15 * MINUTE, IDLE = 30 * 24 * 60 * MINUTE;
const READ = "astwerk:read", WRITE = "astwerk:write", SCOPES = [READ, WRITE];
const scopesOf = (text) => [...new Set(text.split(" ").filter(Boolean))];
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const pairingCode = () => Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join("");

export class Failure extends Error {
  constructor(status, error) { super(error); this.status = status; }
}
export function check(valid, error = "invalid_request", status = 400) {
  if (!valid) throw new Failure(status, error);
}
export function single(params) {
  const values = Object.fromEntries(params);
  check(Object.keys(values).length === params.size);
  return values;
}

/** All secrets are opaque. The database holds digests, never the received
 * messages, tool results, OAuth state or the plaintext bearer credentials. */
export function authorization(issuer, file, changed, now = Date.now) {
  const db = new DatabaseSync(file), resource = issuer + "/mcp";
  db.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, renew INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS links (
      device TEXT PRIMARY KEY, expires INTEGER NOT NULL, pairing TEXT UNIQUE,
      client TEXT REFERENCES clients, challenge TEXT, code TEXT UNIQUE, scope TEXT,
      access TEXT UNIQUE, valid INTEGER, refresh TEXT UNIQUE, audience TEXT
    );
    CREATE INDEX IF NOT EXISTS expiry ON links(expires);
    CREATE TABLE IF NOT EXISTS used (token TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES links ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS family ON used(device);
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const flows = new Map();
  function sweep() {
    for (const [id, flow] of flows) if (flow.expires <= now()) flows.delete(id);
    for (const { device } of db.prepare("DELETE FROM links WHERE expires <= ? RETURNING device").all(now())) changed(device, false);
  }
  function revoke(device) {
    run("DELETE FROM links WHERE device=?", device);
    changed(device, false);
  }
  function registered(client) {
    const row = client && get("SELECT renew FROM clients WHERE id=?", client);
    check(row, "invalid_client");
    return row;
  }
  function register({ redirect_uris, token_endpoint_auth_method = "none", grant_types = ["authorization_code", "refresh_token"], response_types = ["code"] }) {
    check(Array.isArray(redirect_uris) && redirect_uris.length === 1 && redirect_uris[0] === CALLBACK, "invalid_redirect_uri");
    check(token_endpoint_auth_method === "none" && Array.isArray(grant_types) && grant_types.includes("authorization_code") &&
      grant_types.every((type) => ["authorization_code", "refresh_token"].includes(type)) && Array.isArray(response_types) && response_types.length === 1 && response_types[0] === "code", "invalid_client_metadata");
    check(get("SELECT count(*) AS n FROM clients").n < 100_000, "temporarily_unavailable", 503);
    const client_id = random();
    run("INSERT INTO clients VALUES (?, ?)", client_id, Number(grant_types.includes("refresh_token")));
    return { client_id, redirect_uris, token_endpoint_auth_method, grant_types, response_types };
  }
  function start() {
    const secret = random(), code = pairingCode(), expires = now() + 5 * MINUTE;
    run("INSERT INTO links(device, pairing, expires, audience) VALUES (?, ?, ?, ?)", hash(secret), hash(code), expires, resource);
    return { secret, code: code.match(/..../g).join("-"), expires };
  }
  function authorize(params) {
    const { client_id, redirect_uri, response_type, state, resource: target, code_challenge_method, code_challenge, scope = READ } = single(params);
    registered(client_id);
    check(redirect_uri === CALLBACK && response_type === "code" && state && state.length <= 2048);
    check(target === resource, "invalid_target");
    check(code_challenge_method === "S256" && code_challenge?.match(/^[a-zA-Z0-9_-]{43}$/));
    const requested = scopesOf(scope);
    check(requested.includes(READ) && requested.every((item) => SCOPES.includes(item)), "invalid_scope");
    check(flows.size < 5000, "temporarily_unavailable", 503);
    const id = random(), cookie = random();
    flows.set(id, { cookie, client_id, state, code_challenge, scope: requested.join(" "), expires: now() + 5 * MINUTE, attempts: 0 });
    return { id, cookie, write: requested.includes(WRITE) };
  }
  function approve({ id, code = "", action }, cookie) {
    const flow = flows.get(id);
    check(flow && flow.cookie === cookie && flow.expires > now(), "invalid_request", 403);
    const redirect = new URL(CALLBACK);
    redirect.searchParams.set("iss", issuer);
    redirect.searchParams.set("state", flow.state);
    if (action === "cancel") redirect.searchParams.set("error", "access_denied");
    else {
      check(action === "approve");
      if (++flow.attempts >= 5) flows.delete(id);
      const ticket = random();
      const link = get(`UPDATE links SET pairing=NULL, client=?, challenge=?, scope=?, code=?, expires=?
        WHERE pairing=? AND audience=? AND expires>? RETURNING device`, flow.client_id, flow.code_challenge, flow.scope, hash(ticket),
        now() + MINUTE, hash(code.toUpperCase().replace(/[\s-]/g, "")), resource, now());
      if (!link && flows.has(id)) return { write: scopesOf(flow.scope).includes(WRITE) };
      if (link) redirect.searchParams.set("code", ticket);
      else redirect.searchParams.set("error", "access_denied");
    }
    flows.delete(id);
    return redirect.href;
  }
  function token(input) {
    const { client_id, grant_type, code, code_verifier, redirect_uri, refresh_token, scope } = input;
    const { renew } = registered(client_id);
    let link;
    if (grant_type === "authorization_code") {
      check(input.resource === resource, "invalid_target");
      check(redirect_uri === CALLBACK && code && /^[a-zA-Z0-9._~-]{43,128}$/.test(code_verifier ?? ""), "invalid_grant");
      link = get("SELECT * FROM links WHERE code=? AND client=? AND challenge=? AND audience=? AND expires>?", hash(code), client_id, hash(code_verifier), resource, now());
    } else {
      check(renew && grant_type === "refresh_token", "unsupported_grant_type");
      check(input.resource === undefined || input.resource === resource, "invalid_target");
      check(refresh_token, "invalid_grant");
      const key = hash(refresh_token);
      link = get("SELECT * FROM links WHERE refresh=? AND client=? AND audience=? AND expires>?", key, client_id, resource, now());
      if (!link) {
        const used = get("SELECT device FROM used JOIN links USING(device) WHERE token=? AND client=? AND audience=?", key, client_id, resource);
        if (used) revoke(used.device);
      }
    }
    check(link, "invalid_grant");
    // Narrowing the scope requires new local consent to widen it again.
    const wanted = scopesOf(scope ?? link.scope);
    check(wanted.includes(READ) && wanted.every((item) => scopesOf(link.scope).includes(item)), "invalid_scope");
    const result = { access_token: random(), token_type: "Bearer", ...(renew && { refresh_token: random() }), expires_in: ACCESS / 1000, scope: wanted.join(" ") };
    db.exec("BEGIN IMMEDIATE");
    try {
      if (link.refresh) run("INSERT INTO used VALUES (?, ?)", link.refresh, link.device);
      run("UPDATE links SET code=NULL, challenge=NULL, scope=?, access=?, valid=?, refresh=?, expires=? WHERE device=?",
        result.scope, hash(result.access_token), now() + ACCESS, renew ? hash(result.refresh_token) : null, now() + (renew ? IDLE : ACCESS), link.device);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    changed(link.device, true);
    return result;
  }
  function disconnect({ client_id, token }) {
    registered(client_id);
    check(token);
    const link = get("SELECT device FROM links WHERE client=? AND audience=? AND (access=? OR refresh=?)", client_id, resource, hash(token), hash(token));
    if (link) revoke(link.device);
  }
  function lookup(bearer, desktop) {
    if (!bearer) return null;
    const link = desktop ? get("SELECT * FROM links WHERE device=? AND audience=? AND expires>?", hash(bearer), resource, now())
      : get("SELECT * FROM links WHERE access=? AND audience=? AND expires>? AND valid>?", hash(bearer), resource, now(), now());
    if (!link) return null;
    const scopes = scopesOf(link.scope ?? "");
    return { device: link.device, active: !!link.access && scopes.includes(READ), write: scopes.includes(WRITE) };
  }
  return {
    protectedResource: { resource, authorization_servers: [issuer], scopes_supported: SCOPES, bearer_methods_supported: ["header"] },
    metadata: { issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", registration_endpoint: issuer + "/register",
      revocation_endpoint: issuer + "/revoke", revocation_endpoint_auth_methods_supported: ["none"], token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: SCOPES, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true },
    register, start, authorize, approve, token, disconnect, revoke, lookup, sweep, close() { flows.clear(); db.close(); },
  };
}
