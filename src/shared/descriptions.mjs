// An explicit summary travels with the entry's other fields through exports,
// copies, history and undo. A short original paragraph can stand on its own.
// Excerpts always remain derived, so edits never leave a stale generated copy.
export const describes = entry => !!entry.file || entry.kind === "document";
export const isSummary = ({ name }) => /^(?:summary|zusammenfassung)$/i.test(name);
export const summaryOf = entry => entry.metadata?.find(field => isSummary(field) && meaningfulDescription(field.value, entry));
const words = text => String(text ?? "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const key = text => words(text).join(" ");
// Titles, filenames, boilerplate and unreadability notices alone are not descriptions.
// Test words individually so a long string of placeholders stays cheap to reject.
const generic = new Set(`
  the a an this is was could can be no not cannot of for on attached attachment file document image photo screenshot
  description summary missing available later added read readable unreadable opened unavailable unknown access content
  see please original details to provided tbd todo placeholder test new
  das der die dieses diese dem im ist nicht kein keine keinen kann konnte wurde werden von des für zum zur ein eine
  eines einen angehängte angehängten angehängtes anhang datei dokument bild foto beschreibung zusammenfassung vorhanden
  fehlt verfügbar folgt dazu hinzugefügt lesbar unlesbar gelesen ausgelesen geöffnet unbekannt zugriff inhalt hinweis
  siehe bitte platzhalter neue neues neuer ohne angabe
`.trim().split(/\s+/));
export function meaningfulDescription(text, { title, fileName }) {
  const clean = key(String(text ?? "").replace(/(?:https?:\/\/|www\.|mailto:)\S+/giu, ""));
  if (clean.length < 12 || !/\p{L}/u.test(clean)) return false;
  const unique = new Set(clean.split(" "));
  if (unique.size < 3 && !/[\p{Script=Han}\p{Script=Thai}\p{Script=Hiragana}]/u.test(clean)) return false;
  const names = new Set([...words(title), ...words(fileName)]);
  return [...unique].some(word => !generic.has(word) && !names.has(word));
}

// Take only complete, relevant lines. Never infer the contents from a title,
// path, link, markup, code block, image dimensions or model guess.
export function documentExcerpt(entry) {
  const lines = entry.body?.slice(0, 12_000).split(/\r?\n/) ?? [];
  let fence = "", fallback = "";
  for (const raw of lines) {
    const line = raw.trim();
    const marker = /^(~{3,}|\x60{3,})/.exec(line)?.[0];
    if (marker) { if (!fence) fence = marker; else if (marker.startsWith(fence)) fence = ""; continue; }
    if (fence || !line || /^(?:#{1,6}\s|[>|<]|!\[|https?:|[-=* _]+$)/iu.test(line)) continue;
    const prose = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_\x60]/g, "").trim();
    if (!meaningfulDescription(prose, entry)) continue;
    const sentence = /^.{16,290}?[.!?](?=\s|$)/u.exec(prose)?.[0];
    const short = sentence ?? (prose.length <= 300 ? prose : prose.slice(0, 296).toWellFormed().replace(/\s+\S*$/, "") + " …");
    if (!meaningfulDescription(short, entry)) continue;
    if (sentence || prose.length >= 50) return short;
    fallback ||= short;
  }
  return fallback;
}

export function descriptionOf(entry) {
  if (!describes(entry)) return null;
  const explicit = summaryOf(entry)?.value;
  if (explicit) return { text: explicit, source: "summary" };
  const passage = documentExcerpt(entry);
  if (passage) return { text: passage, source: entry.file ? "description" : "excerpt", pending: !entry.file && entry.body.trim().length > 400 };
  return { text: "", source: "missing", image: entry.mime?.startsWith("image/") ?? false };
}
export const needsDescription = value => !!value && (!value.text || !!value.pending);
export const missingDescription = entry => needsDescription(descriptionOf(entry));
