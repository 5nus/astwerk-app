// What an AI application reads of an answer: the answer itself, and then one by
// one what Astwerk has added to it (see `adding` in src/server/mcp.mjs).
const JOINT = "\n\n---\n\n", FIELD = "from_astwerk";
export function textsOf(content) {
  const [first = "", ...more] = content.map(({ text = "" }) => text);
  let value;
  try { value = JSON.parse(first); } catch { return [first, ...more].flatMap((text) => text.split(JOINT)); }
  const holder = Array.isArray(value) ? value.at(-1) : value, words = holder?.[FIELD];
  if (words === undefined) return [first, ...more.flatMap((text) => text.split(JOINT))];
  delete holder[FIELD];
  return [JSON.stringify(value), ...words.split(JOINT)];
}
