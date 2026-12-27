// Optional details of an entry: freely named single-line values. A field
// without a value is a suggestion from a template, never shown as a value.
import { UserError } from "./errors.mjs";

export const METADATA_LIMITS = { fields: 30, name: 80, value: 1000 };
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const key = (name) => name.toLocaleLowerCase("de");
const fail = (message) => { throw new UserError(message); };

/** The checked list, or null for none. */
export function normalizeMetadata(input) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input)) fail("Angaben müssen eine Liste sein");
  if (input.length > METADATA_LIMITS.fields) fail(`Höchstens ${METADATA_LIMITS.fields} Angaben je Eintrag`);
  const seen = new Set();
  const list = input.map((field) => {
    if (typeof field?.name !== "string" || typeof field.value !== "string" || Object.keys(field).length > 2) fail("Jede Angabe braucht name und value als Text");
    const name = field.name.trim(), value = field.value.trim();
    if (!name.isWellFormed() || !value.isWellFormed()) fail("Angaben enthalten ungültige Zeichen.");
    if (!name) fail("Eine Angabe braucht einen Namen");
    if (name.length > METADATA_LIMITS.name) fail(`Name der Angabe ist länger als ${METADATA_LIMITS.name} Zeichen`);
    if (value.length > METADATA_LIMITS.value) fail(`Wert der Angabe ist länger als ${METADATA_LIMITS.value} Zeichen`);
    if (CONTROL.test(name + value)) fail("Angaben dürfen keine Zeilenumbrüche oder Steuerzeichen enthalten");
    if (seen.has(key(name))) fail(`Angabe „${name}“ kommt doppelt vor`);
    seen.add(key(name));
    return { name, value };
  });
  return list.length ? list : null;
}

export const fieldNames = (metadata) => metadata?.map(({ name }) => ({ name, value: "" }));

/** Fields of two merged entries: the kept one wins, the other fills what is missing. */
export function mergeMetadata(kept, other) {
  const fields = new Map((kept ?? []).map((field) => [key(field.name), field]));
  let conflicting = false;
  for (const field of other ?? []) {
    const held = fields.get(key(field.name));
    if (!held?.value) fields.set(key(field.name), field);
    else conflicting ||= !!field.value && field.value !== held.value;
  }
  return { metadata: [...fields.values()].slice(0, METADATA_LIMITS.fields), conflicting: conflicting || fields.size > METADATA_LIMITS.fields };
}
