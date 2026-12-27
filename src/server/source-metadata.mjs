// Literature data of a source from where it is stated reliably: the registry
// of its DOI, and the tags a page carries for reference managers. Nothing is
// guessed from the text of a page, and only a person's request fetches it.
import { doiFromUrl, doiOf, fromCsl } from "./bibliography.mjs";
import { UserError, missing } from "./errors.mjs";
import { item, updateItem } from "./items.mjs";
import { plain } from "./page-head.mjs";
import { isObject } from "./values.mjs";
import { fetchWeb } from "./web-fetch.mjs";
import { fetchPage } from "./web-preview.mjs";

/** Registries add their own bookkeeping; only what describes the publication is taken. */
const REGISTERED = ["type", "author", "editor", "translator", "issued", "container-title", "collection-title", "publisher", "publisher-place", "volume", "issue", "page", "edition", "DOI", "ISBN", "ISSN", "language", "abstract"];
const registry = () => (process.env.ASTWERK_ENV === "test" && process.env.ASTWERK_DOI_RESOLVER) || "https://doi.org/";
/** Literature data in our form, with the title beside them. */
const normalized = ({ title, ...record }) => ({ ...fromCsl(record).bibliography, ...(title && { title }) });

/** What the registry of a DOI holds, or null if it offers nothing readable. */
async function registered(doi) {
  const { status, body } = await fetchWeb(registry() + doi.split("/").map(encodeURIComponent).join("/"), { accept: "application/vnd.citationstyles.csl+json" });
  if (status === 404) throw missing(`Die DOI ${doi} ist nicht registriert.`);
  if (status >= 400) throw new UserError(`Die DOI-Auskunft antwortet mit HTTP ${status}.`, 502);
  let record;
  try { record = JSON.parse(body); } catch { return null; }
  if (!isObject(record)) return null;
  // Some answer with a list where one value is meant.
  for (const key of ["title", "container-title", "ISBN", "ISSN"]) if (Array.isArray(record[key])) [record[key]] = record[key];
  const found = Object.fromEntries(REGISTERED.map((key) => [key, record[key]])), { DOI, abstract } = found, { title } = record;
  if (DOI) found.DOI = doiOf(DOI) ?? doi;
  // Abstracts are marked up as journals do it.
  if (typeof abstract === "string") found.abstract = abstract.replace(/<jats:title>(?:(?!<jats:title>)[^])*?<\/jats:title>/g, "").replace(/<[^<>]+>/g, " ").replace(/\s+/g, " ").trim();
  return normalized({ ...found, title: typeof title === "string" && plain(title, 500) });
}

/** What a page tells reference managers. */
export function pageMetadata({ all, one }) {
  const say = (...names) => one(2000, ...names), author = say("author"), journal = say("citation_journal_title"), conference = say("citation_conference_title");
  const authors = all("citation_author", "dc.creator", "dcterms.creator").map((name) => plain(name)).filter(Boolean);
  return normalized({
    title: one(500, "citation_title", "dc.title", "dcterms.title", "og:title"),
    author: authors.length ? authors : author && !/^https?:/i.test(author) ? [{ literal: author }] : null,
    issued: say("citation_publication_date", "citation_date", "citation_online_date", "article:published_time", "dc.date", "dcterms.issued"),
    publisher: say("citation_publisher", "dc.publisher"), "container-title": journal ?? conference ?? say("citation_book_title"), volume: say("citation_volume"), issue: say("citation_issue"),
    page: [say("citation_firstpage"), say("citation_lastpage")].filter(Boolean).join("-"), DOI: doiOf(say("citation_doi", "dc.identifier")), ISSN: say("citation_issn"), ISBN: say("citation_isbn"), language: say("citation_language"),
    type: journal ? "article-journal" : conference ? "paper-conference" : say("citation_dissertation_institution") ? "thesis" : say("citation_technical_report_institution") ? "report" : null,
  });
}

/** What can be found out about a source. A page is only asked where no DOI is known; the DOI it states is looked up too. */
async function findMetadata({ url, bibliography }) {
  let doi = doiOf(bibliography?.DOI) ?? doiFromUrl(url), page = null, record = null;
  if (!doi) {
    if (!url) throw new UserError("Ohne DOI oder Adresse gibt es nichts abzurufen.");
    const { status, head } = await fetchPage(url);
    if (status >= 400) throw new UserError(`Die Seite antwortet mit HTTP ${status}.`, 502);
    page = head && pageMetadata(head);
    doi = page?.DOI;
  }
  // Without the registry there is still what the page said.
  if (doi) try { record = await registered(doi); } catch (error) { if (!page || !(error instanceof UserError)) throw error; }
  return { ...page, ...record, ...(doi && { DOI: record?.DOI ?? doi }) };
}

/** Fills in what the entry does not say yet, and the day it was looked up. */
export async function completeMetadata(db, id) {
  const before = item(db, id), { title, ...found } = await findMetadata(before);
  return db.write(() => {
    const entry = item(db, id), known = entry.bibliography ?? {}, added = Object.keys(found).filter((key) => known[key] === undefined);
    if (entry.url !== before.url || known.DOI !== before.bibliography?.DOI) throw new UserError("Der Eintrag wurde während des Abrufs geändert. Bitte erneut abrufen.", 409);
    const patch = Object.fromEntries(added.map((key) => [key, found[key]])), today = new Date().toLocaleDateString("sv-SE");
    return { added, ...(title && title !== entry.title && { suggestedTitle: title }), item: added.length ? updateItem(db, id, { bibliography: { accessed: known.accessed ?? today, ...patch } }) : entry };
  });
}
