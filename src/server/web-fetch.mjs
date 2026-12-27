// Fetches from the public web for previews and references. An address comes
// from people, from imported projects or from a page, so it could try to reach
// this computer or its network:
// - only http and https on their usual ports, without credentials;
// - a name is looked up once. Each of its addresses must be public, and only
//   these are connected to, so a second answer of the name server changes nothing;
// - every redirect is checked the same way;
// - time, headers and bytes have limits, also once unpacked;
// - no cookies, no proxy.
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import { UserError } from "./errors.mjs";
import { limiter } from "./limiter.mjs";
import { MiB } from "./limits.mjs";

const SECONDS = 10, REDIRECTS = 5;
const AGENT = "Mozilla/5.0 (compatible; Astwerk-Linkvorschau/1.0)";
const DECODERS = { gzip: zlib.createGunzip, "x-gzip": zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };
// 168.63.129.16 looks public, but inside Azure it answers as the platform itself.
// Addresses like ::ffff:10.0.0.1 are checked by the rules for IPv4.
const INTERNAL = new net.BlockList();
for (const range of `0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 168.63.129.16/32
  ::/96 64:ff9b::/96 64:ff9b:1::/48 100::/64 2001::/23 2001:db8::/32 2002::/16 3fff::/20 5f00::/16 fc00::/7 fe80::/10 fec0::/10 ff00::/8`.split(/\s+/)) {
  const [address, prefix] = range.split("/");
  INTERNAL.addSubnet(address, Number(prefix), `ipv${net.isIP(address)}`);
}
export const isPublic = (address) => net.isIP(address) > 0 && !INTERNAL.check(address, `ipv${net.isIP(address)}`);
/** Tests fetch from a server on this computer. */
const anywhere = () => process.env.ASTWERK_ENV === "test" && process.env.ASTWERK_LINK_PREVIEW_PRIVATE === "1";
/** A few pages at a time; the rest waits. */
const inTurn = limiter(4, 64, "Es werden gerade viele Quellen abgerufen. Bitte gleich erneut versuchen.");

export function checkUrl(value) {
  const text = String(value ?? "").trim(), url = URL.canParse(text) ? new URL(text) : null;
  if (!url) throw new UserError("Die Adresse ist keine gültige URL.");
  if (!/^https?:$/.test(url.protocol)) throw new UserError("Nur http- und https-Adressen haben eine Linkvorschau.");
  if (url.username || url.password) throw new UserError("Adressen mit Zugangsdaten werden nicht abgerufen.");
  if (!["", "80", "443"].includes(url.port) && !anywhere()) throw new UserError("Nur Adressen auf den Standardports 80 und 443 werden abgerufen.");
  url.hash = "";
  return url;
}

const gone = () => new UserError("Die Seite ist nicht erreichbar.", 502), tooSlow = () => new UserError("Die Seite hat nicht rechtzeitig geantwortet.", 504), tooLarge = () => new UserError("Die Datei hinter der Adresse ist zu groß.", 413);
/** Settles like the promise unless the time is over first. */
const inTime = (promise, signal) => new Promise((resolve, reject) => {
  const late = () => reject(tooSlow());
  if (signal.aborted) late();
  signal.addEventListener("abort", late, { once: true });
  promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", late));
});

async function addressesOf(url, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, ""), literal = net.isIP(host), unknown = () => { throw new UserError(`Der Server ${host} wurde nicht gefunden.`, 502); };
  // The system may take much longer to give up than we do.
  const found = literal ? [{ address: host, family: literal }] : await inTime(dns.lookup(host, { all: true, verbatim: true }).catch(unknown), signal);
  if (!found.length) unknown();
  if (!anywhere() && !found.every(({ address }) => isPublic(address))) throw new UserError("Diese Adresse zeigt auf ein lokales oder internes Netz und wird nicht abgerufen.", 403);
  return found;
}

/** One request to checked addresses. Answers with the response, or with where it leads. */
function ask(url, addresses, accept) {
  const request = (url.protocol === "https:" ? https : http).request(url, { method: "GET", agent: false, maxHeaderSize: 32 * 1024,
    headers: { "User-Agent": AGENT, Accept: accept, "Accept-Encoding": "gzip, deflate, br", "Accept-Language": "de,en;q=0.8" },
    // Never at once: without a route to the address the connection would fail before anybody listens for it, and that ends the app.
    lookup: (_, { all } = {}, answer) => setImmediate(() => (all ? answer(null, addresses) : answer(null, addresses[0].address, addresses[0].family))) });
  // A server may also switch protocols or hang up without a word.
  const response = new Promise((resolve, reject) => { request.once("response", resolve).once("upgrade", (_, socket) => socket.destroy()).on("error", () => reject(gone())).once("close", () => reject(gone())); });
  request.end();
  return { request, response };
}

/** The bytes of a response up to `limit`. With `head` only the head of a page is wanted: what follows it, or is over the limit, is left. */
async function contentOf(response, limit, head) {
  if (!head && Number(response.headers["content-length"]) > limit) throw tooLarge();
  const decoder = DECODERS[String(response.headers["content-encoding"] ?? "").toLowerCase()]?.(), chunks = [];
  // An answer that breaks off does not end what unpacks it.
  if (decoder) response.once("close", () => decoder.end());
  let size = 0;
  try {
    for await (const chunk of decoder ? response.pipe(decoder) : response) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit && !head) throw tooLarge();
      if (size > limit || (head && /<\/head\s*>|<body[\s>]/i.test(chunk.toString("latin1")))) break;
    }
  } catch (error) { throw error instanceof UserError ? error : new UserError("Die Antwort der Seite ist beschädigt.", 502); }
  return Buffer.concat(chunks).subarray(0, limit);
}

/** Fetches a page or file: { url, status, headers, body }. `url` is where the redirects led. */
export const fetchWeb = (value, { accept = "*/*", limit = MiB, head = false, seconds = SECONDS } = {}) => inTurn(async () => {
  const signal = AbortSignal.timeout(seconds * 1000);
  let url = checkUrl(value);
  for (let hop = 0; hop <= REDIRECTS; hop++) {
    const { request, response } = ask(url, await addressesOf(url, signal), accept);
    try {
      const answer = await inTime(response, signal), { statusCode: status, headers } = answer, onward = status >= 300 && status < 400 && headers.location;
      if (!onward) return { url, status, headers, body: await inTime(contentOf(answer, limit, head), signal) };
      try { url = checkUrl(new URL(onward, url)); } catch (error) { throw new UserError(`Die Seite leitet auf eine nicht abrufbare Adresse weiter. ${error.message}`, 502); }
    } finally { request.destroy(); } // whatever is still coming is not wanted
  }
  throw new UserError("Die Seite leitet zu oft weiter.", 502);
});
