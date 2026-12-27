// Connects the window with the server inside the same process. Nothing listens
// on a port, so no other program and no other user of this computer gets in.
import http from "node:http";
import { Readable, duplexPair } from "node:stream";

export const HOST = "app";

/** Turns a web request into one to `server` and its answer back into a web response. */
export const through = (server) => (request) => new Promise((resolve, reject) => {
  request.signal?.throwIfAborted();
  const url = new URL(request.url), { origin, ...headers } = Object.fromEntries(request.headers);
  if (url.protocol !== "astwerk:" || url.host !== HOST || url.username || url.password || (origin !== undefined && origin !== `astwerk://${HOST}`))
    return resolve(new Response("Forbidden", { status: 403 }));
  const { pathname, search } = url, [inside, outside] = duplexPair();
  server.emit("connection", inside);
  const call = http.request({ createConnection: () => outside, method: request.method, path: pathname + search, headers: { ...headers, host: HOST } }, (answer) => {
    const known = new Headers();
    for (const [name, value] of Object.entries(answer.headers)) if (!["connection", "keep-alive", "transfer-encoding"].includes(name)) known.set(name, String(value));
    const empty = request.method === "HEAD" || [204, 304].includes(answer.statusCode);
    if (empty) answer.resume();
    resolve(new Response(empty ? null : Readable.toWeb(answer), { status: answer.statusCode, headers: known }));
  });
  call.once("error", reject);
  request.signal?.addEventListener("abort", () => call.destroy(), { once: true });
  if (request.body) Readable.fromWeb(request.body).once("error", (error) => call.destroy(error)).pipe(call);
  else call.end();
});
