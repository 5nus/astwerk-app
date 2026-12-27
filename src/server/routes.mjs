// How the modules of the API announce their addresses, and what a handler may
// answer with. A handler gets { params, body, query, lang, req } and returns
// JSON, a text (sent as Markdown) or an Answer.

/** A file or a page of one. `body`: text, bytes or a stream; with `etag` the browser may keep it and only asks whether it is still the same. */
export class Answer {
  constructor(body, type, { headers = {}, etag = null } = {}) { Object.assign(this, { body, type, headers, etag }); }
}
/** Headers that make the browser save the answer as a file. */
export const download = (name) => ({ "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });

/** `on(method, "/projects/:id/order", handler)` adds an address below /api; with { raw: true } the handler reads the body from `req` itself. */
export function routeTable() {
  const routes = [];
  return { routes, on: (method, path, run, { raw = false } = {}) => routes.push({ method, pattern: new RegExp(`^/api${path.replaceAll(":id", "(\\d+)")}$`), run, raw }) };
}
