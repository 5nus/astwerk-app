// Short forms for the JSON Schemas of the operations AI applications call, and
// the check of an input against them.
import { Ajv } from "ajv";

export const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
/** A published input that older clients know without additionalProperties; unknown fields are refused all the same. */
export const input = (required, properties) => ({ type: "object", ...(required.length && { required }), properties });
export const array = (items, maxItems, minItems = 0) => ({ type: "array", ...(minItems && { minItems }), maxItems, items });
export const string = (maxLength) => ({ type: "string", maxLength });
export const label = (maxLength) => ({ ...string(maxLength), minLength: 1 });
export const choice = (...values) => ({ type: "string", enum: values });
export const number = (minimum, maximum) => ({ type: "integer", minimum, ...(maximum !== undefined && { maximum }) });
export const flag = { type: "boolean" };
export const oneOf = (...choices) => ({ oneOf: choices });
export const nullable = (schema) => oneOf(schema, { type: "null" });
/** One branch of `variants`: the field `name` is fixed to `value`. */
export const branch = (name, value, properties = {}, required = Object.keys(properties)) => object({ [name]: { const: value }, ...properties }, [name, ...required]);
/** An object whose field `name` decides which others belong to it. All of them are also listed at the top, for clients that ignore oneOf. */
export function variants(name, ...branches) {
  const properties = Object.assign({}, ...branches.map((each) => each.properties));
  properties[name] = choice(...branches.map((each) => each.properties[name].const));
  return { ...object(properties, [name]), oneOf: branches };
}

/**
 * The same input, shorter, for the list of tools every conversation carries:
 * what a branch of `variants` repeats from the fields above it is only named
 * there, a repeated explanation is given once, and "any number" needs no limit.
 */
export function compact(schema) {
  const same = (name, each) => JSON.stringify(schema.properties[name]) === JSON.stringify(each), told = new Set();
  const shorter = (value) => {
    if (Array.isArray(value)) return value.map(shorter);
    if (value === null || typeof value !== "object") return value;
    const text = typeof value.description === "string" && JSON.stringify(value), again = told.has(text);
    if (text) told.add(text);
    return Object.fromEntries(Object.entries(value).filter(([key, each]) => !(key === "maximum" && each === Number.MAX_SAFE_INTEGER) && !(key === "description" && again)).map(([key, each]) => [key, shorter(each)]));
  };
  if (!schema.oneOf || !schema.properties) return shorter(schema);
  return shorter({ ...schema, oneOf: schema.oneOf.map((each) => ({ ...each, properties: Object.fromEntries(Object.entries(each.properties).map(([name, one]) => [name, same(name, one) ? {} : one])) })) });
}

export const id = number(1, Number.MAX_SAFE_INTEGER);
export const revision = number(0);
export const project = oneOf(id, label(200));
export const projectRef = { description: "Projekt-ID oder exakter Projektname", oneOf: [id, { type: "string", minLength: 1, maxLength: 200 }] };
export const token = { type: "string", pattern: "^[a-f0-9-]{36}$" };

// ── What is wrong with an input ─────────────────────────────

const WORDS = { string: "ein Text", integer: "eine ganze Zahl", number: "eine Zahl", boolean: "true oder false", array: "eine Liste", object: "ein Objekt", null: "null" };
const typeOf = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value);
const typesOf = ({ type, const: only, enum: values }) => (type ? [type].flat() : only !== undefined ? [typeOf(only)] : values ? [...new Set(values.map(typeOf))] : Object.keys(WORDS));
const takes = (schema, value) => typesOf(schema).some((type) => type === typeOf(value) || (type === "number" && Number.isInteger(value)));
const named = (values) => values.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(", ");
/**
 * Names every mistake where it is, together with what is possible there, so
 * that an AI application can correct its call. Of several branches only the
 * one that was meant counts: the checker itself would list the errors of all.
 */
function mistakes(schema, value, at = "") {
  const here = at || "Die Eingabe", inside = (name) => (at ? `${at}.${name}` : name), { oneOf: choices, properties, required = [] } = schema, either = choices?.every((each) => each.required && !each.type);
  if (choices && !either) {
    const field = Object.keys(choices[0].properties ?? {}).find((name) => choices.every((each) => each.properties?.[name]?.const !== undefined));
    if (field && typeOf(value) === "object") {
      const meant = choices.find((each) => each.properties[field].const === value[field]);
      return meant ? mistakes(meant, value, at) : [`${inside(field)} muss eines davon sein: ${named(choices.map((each) => each.properties[field].const))}`];
    }
    const near = choices.filter((each) => takes(each, value));
    if (!near.length) return [`${here} muss ${choices.flatMap(typesOf).map((type) => WORDS[type]).join(" oder ")} sein`];
    const found = near.map((each) => mistakes(each, value, at));
    return found.every((each) => each.length) ? found[0] : [];
  }
  if (!takes(schema, value)) return [`${here} muss ${typesOf(schema).map((type) => WORDS[type]).join(" oder ")} sein`];
  if (schema.const !== undefined && value !== schema.const) return [`${here} muss ${JSON.stringify(schema.const)} sein`];
  if (schema.enum && !schema.enum.includes(value)) return [`${here} muss eines davon sein: ${named(schema.enum)}`];
  if (typeof value === "number") return value < schema.minimum || value > schema.maximum ? [`${here} liegt außerhalb des Erlaubten (${schema.minimum ?? "…"} bis ${schema.maximum ?? "…"})`] : [];
  if (typeof value === "string") {
    if (value.length < schema.minLength) return [`${here} darf nicht leer sein`];
    return value.length > schema.maxLength ? [`${here} ist zu lang (höchstens ${schema.maxLength} Zeichen)`] : schema.pattern && !new RegExp(schema.pattern, "u").test(value) ? [`${here} hat nicht die Form ${schema.pattern}`] : [];
  }
  if (Array.isArray(value)) {
    if (value.length < schema.minItems || value.length > schema.maxItems) return [`${here} muss ${schema.minItems ?? 0} bis ${schema.maxItems} Einträge haben`];
    return schema.items ? value.flatMap((each, index) => mistakes(schema.items, each, `${at}[${index}]`)) : [];
  }
  if (!properties || value === null || typeof value !== "object") return [];
  const unknown = schema.additionalProperties === false ? Object.keys(value).filter((name) => !Object.hasOwn(properties, name)) : [];
  return [...required.filter((name) => value[name] === undefined).map((name) => `${inside(name)} fehlt`),
    ...(unknown.length ? [`${unknown.slice(0, 5).map((name) => `„${inside(name.slice(0, 60))}“`).join(", ")} gibt es nicht, möglich ${Object.keys(properties).length === 1 ? "ist" : "sind"} dort: ${named(Object.keys(properties))}`] : []),
    ...Object.entries(value).filter(([name, each]) => Object.hasOwn(properties, name) && each !== undefined).flatMap(([name, each]) => mistakes(properties[name], each, inside(name))),
    ...(either && choices.filter((each) => each.required.every((name) => value[name] !== undefined)).length !== 1 ? [`${here} braucht genau eines von: ${named(choices.flatMap((each) => each.required))}`] : []),
    ...(Object.keys(value).length < schema.minProperties ? [`${here} enthält zu wenig, möglich sind: ${named(Object.keys(properties))}`] : [])];
}

const ajv = new Ajv({ strict: false, validateSchema: false, allErrors: true }), validators = new WeakMap();
/** What is wrong with a value, or null. */
export function problemsOf(schema, value) {
  const closed = schema.properties ? { ...schema, additionalProperties: false } : schema;
  if (!validators.has(schema)) validators.set(schema, ajv.compile(closed));
  const valid = validators.get(schema);
  return valid(value) ? null : mistakes(closed, value).slice(0, 4).join("; ") || ajv.errorsText(valid.errors);
}
