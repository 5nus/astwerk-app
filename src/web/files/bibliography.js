// What is known about a source, stored as CSL-JSON, in the words people read.
// Only what somebody stated is shown; nothing here guesses.
import { formatDate, t, tc } from "../core.js";

export const joined = (parts, by = " · ") => parts.filter(Boolean).join(by);
export const unknown = () => tc("detail", "Unknown");

export const types = () => ({ __proto__: null,
  "article-journal": t("Journal article"), "article-magazine": t("Magazine article"), "article-newspaper": t("Newspaper article"), book: t("Book"), chapter: t("Book chapter"), "paper-conference": t("Conference paper"),
  thesis: t("Thesis"), report: t("Report"), webpage: t("Website"), "post-weblog": t("Blog post"), dataset: t("Data set"), software: "Software", manuscript: t("Manuscript"), standard: t("Standard"), legislation: t("Law"),
  patent: "Patent", "entry-encyclopedia": t("Encyclopedia entry"), interview: "Interview", motion_picture: "Film", speech: tc("type", "Presentation"), document: t("Document"),
});
export const typeName = (type) => type && (types()[type] ?? type);

const fullName = (name) => name.literal ?? joined([name.given, name["dropping-particle"], name["non-dropping-particle"], name.family, name.suffix], " ");
const shortName = (name) => name.literal ?? name.family ?? fullName(name);
/** "Surname, first name", the way a name is typed. */
export const typedName = (name) => name.literal ?? joined([joined([name["non-dropping-particle"], name.family], " "), name.given], ", ");
export const people = (names = []) => names.map(fullName).filter(Boolean);

const partsOf = (date) => date?.["date-parts"]?.[0], written = (date) => String(date?.raw ?? date?.literal ?? "");
export const yearOf = (date) => partsOf(date)?.[0] ?? /\b(1[5-9]|20)\d\d\b/.exec(written(date))?.[0];
export function dateName(date) {
  const [year, month, day] = partsOf(date) ?? [];
  if (!month) return year === undefined ? written(date) : String(year);
  return formatDate(new Date(0).setUTCFullYear(year, month - 1, day ?? 1), { timeZone: "UTC", year: "numeric", month: "long", ...(day && { day: "numeric" }) });
}
export const typedDate = (date) => partsOf(date)?.map((part, k) => String(part).padStart(k ? 2 : 4, "0")).join("-") ?? written(date);

export const isSource = ({ kind, bibliography }) => kind === "source" || !!bibliography;
/** "Müller et al. · 2021 · Forest Papers" */
export function citation({ author, editor, issued, publisher, "container-title": container } = {}) {
  const [first, second, ...more] = (author ?? editor ?? []).map(shortName);
  return joined([more.length ? t("{name} et al.", { name: first }) : second ? t("{first} and {second}", { first, second }) : first, yearOf(issued), container ?? publisher]);
}
/** What a citation needs and the source does not say. */
export const gaps = ({ bibliography: { author, editor, issued, type } = {} }) => [!author && !editor && t("Author"), !issued && tc("detail", "Date"), !type && t("Publication type")].filter(Boolean);
