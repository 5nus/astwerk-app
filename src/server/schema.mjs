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

export const id = number(1, Number.MAX_SAFE_INTEGER);
export const revision = number(0);
export const project = oneOf(id, label(200));
export const projectRef = { description: "Projekt-ID oder exakter Projektname", oneOf: [id, { type: "string", minLength: 1, maxLength: 200 }] };
export const token = { type: "string", pattern: "^[a-f0-9-]{36}$" };

const ajv = new Ajv({ strict: false, validateSchema: false, allErrors: true }), validators = new WeakMap();
/** What is wrong with a value, or null. */
export function problemsOf(schema, value) {
  if (!validators.has(schema)) validators.set(schema, ajv.compile(schema.properties ? { ...schema, additionalProperties: false } : schema));
  const valid = validators.get(schema);
  return valid(value) ? null : ajv.errorsText(valid.errors);
}
