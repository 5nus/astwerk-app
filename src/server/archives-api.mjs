// The addresses of whole projects: as Markdown folders in a ZIP file, back as
// new projects, and the example project.
import { once } from "node:events";
import path from "node:path";
import { Readable } from "node:stream";
import { checkExport, exportName, exportZip, importZip, limits, received } from "./archives.mjs";
import { createExample } from "./demo.mjs";
import { UserError } from "./errors.mjs";
import { limiter } from "./limiter.mjs";
import { MiB } from "./limits.mjs";
import { text } from "./values.mjs";
import { Answer, download } from "./routes.mjs";

const STALLED = 120_000;
const exports = limiter(2, 4, "Es laufen gerade mehrere Exporte. Bitte gleich erneut versuchen."), imports = limiter(1, 2, "Es läuft bereits ein Import. Bitte gleich erneut versuchen.");
/** The stream takes its turn and keeps it until it ends or breaks. */
async function* inTurn(pieces) {
  const leave = await new Promise((entered, refused) => exports(() => new Promise(entered)).catch(refused));
  try { yield* pieces; } finally { leave(); }
}

export function archiveRoutes(on, db) {
  const archive = async (req, id, query, rescue = false) => {
    const confirmation = query?.get("confirmation"), expected = query?.get("version");
    if (rescue && !confirmation) throw new UserError("Bitte zuerst den Export prüfen.", 409);
    const name = exportName(db, id), headers = download(rescue ? name.replace(/\.zip$/, "-UNVOLLSTAENDIG.zip") : name);
    if (rescue) headers["X-Astwerk-Incomplete"] = "1";
    const body = Readable.from(inTurn(exportZip(db, id, { confirmation, expected, allowDamaged: rescue })), { objectMode: false });
    // A reader that has stopped would hold its turn for ever. What fails before the first byte still gets a proper answer.
    req.socket.setTimeout?.(STALLED);
    await once(body, "readable");
    return new Answer(body, "application/zip", { headers });
  };
  on("GET", "/projects/:id/export/check", ({ params: [id], query }) => exports(() => checkExport(db, id, { json: query.get("json") === "1" })));
  on("GET", "/projects/:id/export/markdown", ({ params: [id], req, query }) => archive(req, id, query));
  on("GET", "/projects/:id/export/rescue", ({ params: [id], req, query }) => archive(req, id, query, true));
  on("GET", "/export/markdown", ({ req }) => archive(req));

  on("POST", "/import/markdown", ({ req, query }) => {
    if (new Set(query.keys()).size !== query.size) throw new UserError("Mehrdeutige Angaben zum Hochladen.");
    const { upload } = limits(), given = (name) => query.get(name) ?? undefined, fileName = text(path.posix.basename((given("file") ?? "").replaceAll("\\", "/")), "Dateiname", 300);
    // A page from elsewhere cannot send this type without asking first.
    if (req.headers["content-type"] !== "application/zip") throw new UserError("Erwartet wird eine ZIP-Datei.", 415);
    if (Number(req.headers["content-length"]) > upload) throw new UserError(`Die ZIP-Datei ist größer als ${upload / MiB} MiB.`, 413);
    return imports(() => received(db, req, async (file, fingerprint) => {
      // What is imported is what the preview showed.
      if ((given("expected") ?? fingerprint) !== fingerprint) throw new UserError("Die Datei hat sich seit der Vorschau geändert. Bitte erneut auswählen.", 409);
      const options = { fileName, name: given("name"), exact: given("exact") === "1", confirmation: given("confirmation") };
      const request_id = given("request_id"), request = request_id === undefined ? undefined : { request_id, fingerprint, ...options };
      return { fingerprint, ...await importZip(db, file, { ...options, preview: given("preview") === "1", request, fingerprint }) };
    }));
  }, { raw: true });

  on("POST", "/demo", ({ lang }) => createExample(db, lang));
}
