// The addresses of files as people read them: text, pages, pictures, and
// previews of the web pages entries point to.
import { hash } from "node:crypto";
import { keptPicture } from "./cache.mjs";
import { documentModel, markPdf, pageLayer, pictureOf, readableText, searchPdf, sheetCsv, widthOf } from "./documents.mjs";
import { UserError, missing } from "./errors.mjs";
import { item } from "./items.mjs";
import { alpha } from "./limits.mjs";
import { Answer, download } from "./routes.mjs";
import { completeMetadata } from "./source-metadata.mjs";
import { linkPicture, linkPreview } from "./web-preview.mjs";

/** Nothing foreign is fetched for hosted accounts. */
const notHosted = (message) => { if (alpha()) throw new UserError(message, 403); };

export function documentRoutes(on, db) {
  const get = (path, answer) => on("GET", `/items/:id/${path}`, ({ params: [id], query, req }) => answer(item(db, id), Object.fromEntries(query), req));
  /** Under one key a picture stays the same, so the browser only asks whether it still has the right one. */
  async function picture({ headers }, { key, make }) {
    const etag = `"${hash("sha256", key).slice(0, 32)}"`;
    return new Answer(headers["if-none-match"] === etag ? "" : await keptPicture(db.dir, key, make), "image/webp", { etag, headers: { "Content-Security-Policy": "sandbox" } });
  }
  function addressOf({ id, url }) {
    if (!url) throw missing(`Eintrag #${id} hat keine Adresse.`);
    notHosted("Externe Linkvorschauen sind in der Alpha deaktiviert.");
    return url;
  }

  get("text", (entry) => readableText(db, entry));
  get("document", async (entry, window) => ({ item: entry.id, fileName: entry.fileName, ...(await documentModel(db, entry, window)) }));
  get("search", (entry, { q }) => searchPdf(db, entry, q));
  get("marks", (entry, { q, pages }) => markPdf(db, entry, q, pages));
  get("layer", (entry, { page }) => pageLayer(db, entry, page));
  get("sheet\\.csv", async (entry, { sheet }) => {
    const { csv, name } = await sheetCsv(db, entry, sheet), file = `${(entry.fileName ?? "Tabelle").replace(/\.xlsx$/i, "")} – ${name}.csv`;
    return new Answer(csv, "text/csv; charset=utf-8", { headers: download(file.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")) });
  });
  get("preview", (entry, asked, req) => picture(req, pictureOf(db, entry, asked)));
  get("link", async (entry, { refresh }) => {
    const { imageUrl, ...preview } = await linkPreview(db.dir, addressOf(entry), refresh === "1");
    return { item: entry.id, ...preview, image: imageUrl ? `/api/items/${entry.id}/link/image` : null };
  });
  get("link/image", async (entry, { width }, req) => picture(req, await linkPicture(db.dir, addressOf(entry), widthOf(width))));
  on("POST", "/items/:id/metadata", ({ params: [id] }) => {
    notHosted("Externe Metadaten sind in der Alpha deaktiviert.");
    return completeMetadata(db, id);
  });
}
