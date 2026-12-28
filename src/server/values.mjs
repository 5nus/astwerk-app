// Checks of single values that arrive from outside.
import { foreign, framed, original, signed } from "../shared/own-words.mjs";
import { decodeImport, prefix } from "../shared/unicode.mjs";
import { UserError } from "./errors.mjs";

/** An ID or revision can pass through a path or a query as decimal text.
 * Do not let Number coerce arrays, round fractions or accept a different base. */
export function decimal(value) {
  const number = typeof value === "string" && /^(?:0|[1-9]\d{0,15})$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= 0 ? number : NaN;
}
export function identifier(value, message = "Ungültige ID.") {
  const id = decimal(value);
  if (Number.isNaN(id)) throw new UserError(message);
  return id;
}
export function text(value, field, max = 1_000_000) {
  if (typeof value !== "string") throw new UserError(`${field} muss Text sein`);
  if (value.includes("\0") || !value.isWellFormed()) throw new UserError(`${field} enthält ungültige Zeichen`);
  if (value.length > max) throw new UserError(`${field} ist zu lang`);
  return value;
}
export function name(value) {
  const trimmed = text(value, "Name", 200).trim();
  if (!trimmed) throw new UserError("Name fehlt");
  return trimmed;
}
export function webUrl(value) {
  if (value === null || value === undefined || value === "") return null;
  const url = text(value, "URL", 2000).trim();
  if (!/^https?:\/\/\S+$/i.test(url)) throw new UserError("URL muss mit http:// oder https:// beginnen");
  return url;
}
export function oneOf(values, value, what) {
  if (typeof value !== "string") throw new UserError(what);
  if (!values.includes(value)) throw new UserError(`${what}: ${value}`);
  return value;
}
export const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

export { foreign, framed, original, prefix, signed };
/** A title or name inside a sentence of Astwerk to an AI application: on one line, and in quotation marks it cannot close. */
export const quoted = (name, most = 80) => JSON.stringify(prefix(name.replace(/[\s\p{Cc}]+/gu, " ").trim(), most));

/** A text import replaces the original. Only decode unambiguous Unicode. */
export function importedText(bytes) {
  const decoded = decodeImport(bytes);
  if (decoded === null) throw new UserError("Bitte die Datei als UTF-8 ohne Nullzeichen speichern.", 415);
  return decoded;
}
