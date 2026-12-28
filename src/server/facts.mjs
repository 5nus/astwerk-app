// The exact things in a text that somebody would miss if it were written anew:
// figures, dates, addresses, the names of files and functions, and what it
// refers to. In doubt something is no such thing ("and/or", "km/h"), because a
// wrong hint costs more than a missed one.
const MONTHS = "januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember".split("|"), DATED = new RegExp(`(?<!\\d)(\\d{1,2})\\. ?(${MONTHS.join("|")})(?!\\p{L})(?: (\\d{4}))?`, "giu");
const COUNTED = new Map([["zehn", 10], ["elf", 11], ["zwölf", 12], ["ten", 10], ["eleven", 11], ["twelve", 12]]);
const day = (year, month, date) => `${year ? `${year}-` : ""}${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
/** Dates and numbers in one spelling: "22.12.2026" and "22. Dezember 2026" say the same, and so do "20.000" and "20000". */
export const evenly = (text) => text.replace(DATED, (_, date, month, year) => day(year, MONTHS.indexOf(month.toLowerCase()) + 1, date)).replace(/(?<![\d.])(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])\.(\d{4})?(?!\d)/g, (_, date, month, year) => day(year, month, date))
  .replace(/(?<=(?<![\d.])\d{1,3})[.\u202F\u00A0](?=\d{3}(?![\d.]))/g, "").replace(/(?<!\p{L})(?:zehn|elf|zwölf|ten|eleven|twelve)(?!\p{L})/giu, (word) => COUNTED.get(word.toLowerCase()));

// Every part begins where a word begins, so that no text takes long.
const PARTS = {
  address: String.raw`https?:\/\/[^\s)\]]+`,
  mention: String.raw`\[\[#\d+\]\]`,
  name: "`[^`\\n]+`|(?<![\\p{L}\\d_])\\p{Ll}+(?:_\\p{Ll}+|\\p{Lu}\\p{Ll}+)+(?![\\p{L}\\d_])",
  reference: String.raw`#\d+`,
  file: String.raw`(?<![\p{L}\d_.~/-])[\p{L}\d_.~-]*(?:\/[\p{L}\d_.-]+)+|(?<![\p{L}\d_.~/-])[\p{L}\d_-]+\.(?:mjs|js|ts|css|html|md|sh|json|pdf|csv|txt)(?!\p{L})`,
  commit: String.raw`(?<![\p{L}\d])(?=[a-f]*\d)(?=\d*[a-f])[a-f\d]{7,40}(?![\p{L}\d])`,
  figure: String.raw`\d+(?:[.,:-]\d+)*`,
};
const EXACT = new RegExp(Object.entries(PARTS).map(([kind, part]) => `(?<${kind}>${part})`).join("|"), "gu");
/** "and/or" joins two words. A path has an ending, several parts, or a part no word looks like. */
const isPath = (name) => /\.\p{Ll}{1,5}$/u.test(name) || name.split("/").length > 2 || /\/[a-z\d.]*[-_\d][a-z\d._-]*$/.test(name);
/** `done` set as code is a word like any other, `item_revision` is not. */
const isName = (code) => /[\d/._]|\p{Ll}\p{Lu}/u.test(code);
/** → Map of each exact thing in a text and its kind. */
export function factsIn(text) {
  const found = new Map();
  for (const { 0: whole, groups } of evenly(text).matchAll(EXACT)) {
    const kind = Object.keys(groups).find((each) => groups[each] !== undefined), fact = whole.replace(/^`|`$|[.,:]+$/g, "");
    if (fact.length > 1 && (kind !== "file" || !fact.includes("/") || isPath(fact)) && (kind !== "name" || isName(fact))) found.set(fact, kind);
  }
  return found;
}
/**
 * What `now` no longer says of what stood in `before`: [[fact, kind], …]. A
 * figure that another one took the place of has changed and is not lost, and
 * the same goes for an address or a name.
 */
export function factsLost(before, now) {
  const had = factsIn(before), has = factsIn(now), text = evenly(now), gone = [...had].filter(([fact]) => !text.includes(fact)), lost = [];
  for (const [kind, list] of Map.groupBy(gone, ([, kind]) => kind)) if (list.length > [...has].filter(([fact, other]) => other === kind && !had.has(fact)).length) lost.push(...list);
  return lost;
}
