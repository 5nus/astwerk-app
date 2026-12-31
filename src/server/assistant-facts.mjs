// Only inspect passages already selected for this run. No current year is
// assumed: February 29 is a valid possibility unless the year is known.
const months = new Map();
for (const language of ["de", "en"]) {
  const format = new Intl.DateTimeFormat(language, { month:"long", timeZone:"UTC" });
  for (let m = 1; m <= 12; m++) months.set(format.format(Date.UTC(2000, m-1, 1)).toLowerCase(), m);
}
const month = [...months.keys()].join("|");
const named = new RegExp(
  String.raw`\b(?:(\d{1,2})\.?\s+(${month})|(${month})\s+(\d{1,2}))\b(?:,?\s+([1-9]\d{3})\b)?`, "giu");

function* dates(text) {
  for (const [label, before, a, b, after, year] of text.matchAll(named))
    yield { label, year, month:months.get((a ?? b).toLowerCase()), day:Number(before ?? after) };
  for (const [label, year, m, d] of text.matchAll(/\b([1-9]\d{3})-(\d{2})-(\d{2})\b/g))
    yield { label, year, month:Number(m), day:Number(d) };
}

// A signal to both passes, never an automatically published note. A document
// might quote an old mistake or be discussing invalid dates deliberately.
export function calendarIssue(...passages) {
  for (const text of passages) {
    if (!text) continue;
    for (const { label, year, month, day } of dates(text)) {
      if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year ?? 2000, month, 0)).getUTCDate())
        return label;
    }
  }
}

// Compare complete values, including in the proposed action. Bare digits
// cannot justify "10. Mai" from "10 Uhr", or "12:30" from 12 people and 30 seats.
const numericValues = new RegExp(
  String.raw`\b(?:${month})\s+\d{1,2}\b|\b\d{1,2}\.?\s+(?:${month})\b|-?\p{Nd}+(?:[.,:/-]\p{Nd}+)*`, "giu");
const markers = /(?<![\p{L}\d_])(?:heute|morgen|übermorgen|gestern|today|tonight|tomorrow|yesterday|[a-z]\w*_\w+)(?![\p{L}\d_])/giu;
// Models can change "12" to "ten" even in a note that repeats the correct
// digits elsewhere. Normalize common whole words before grouping times.
// Skip indefinite articles and pronouns such as "ein" and "one".
const counts = new Map();
for (const words of [
  "null eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn zwanzig",
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty",
]) words.split(" ").forEach((word,n) => { if (word !== "one") counts.set(word, String(n)); });
const countWord = /(?<![\p{L}\p{N}_])\p{L}+(?![\p{L}\p{N}_])/gu;
const interval = /\b(\d{1,2})(?:[.:](\d{2}))?\s*(?:uhr\s*)?(?:bis|[–—-])\s*(\d{1,2})(?:[.:](\d{2}))?\s*uhr\b/gu;
const clock = (hour, minutes) => Number(hour) + ":" + (minutes || "00");
const numbers = value => value.replace(/\s+/gu, " ").toLowerCase()
  .replace(countWord, word => counts.get(word) ?? word);
function facts(value) {
  const text = numbers(value)
    .replaceAll("−","-").replaceAll("+/-","±")
    .replace(interval, (_, h, m, end, mins) => clock(h, m) + " bis " + clock(end, mins))
    .replace(/\b(\d{1,2})(?:[.:](\d{2}))?\s*uhr\b/gu, (_, h, m) => clock(h, m))
    .replace(/\b0(\d:\d\d)\b/gu, "$1");
  return [...(text.match(numericValues) ?? []), ...(text.match(markers) ?? [])];
}

// The event and the document announcing it can share almost all their words.
// Keep at least one distinguishing term from the item to be corrected when
// available. Matching two numbers alone can turn an event into a print date.
function mentionsTarget(observation, fixed, other) {
  const words = texts => texts.join(" ").normalize("NFKC").toLowerCase().match(/\p{L}{4,}/gu) ?? [];
  const shared = new Set(words(fixed));
  const terms = new Set(words(other).filter(word => !shared.has(word) && !months.has(word)));
  return !terms.size || words([observation]).some(word => terms.has(word));
}

// Both values can be genuine while the proposed correction points the wrong
// way. Only constrain the case of one date or time per source, one binding.
function respectsDecision([observation, action], fixed, other, extract) {
  const a = new Set(fixed.flatMap(extract)), b = new Set(other.flatMap(extract));
  if (a.size !== 1 || b.size !== 1 || a.has([...b][0])) return true;
  const observed = new Set(extract(observation));
  return [...a, ...b].every(v => observed.has(v)) && extract(action).every(v => a.has(v))
    && mentionsTarget(observation, fixed, other);
}

// Do not turn an explicit ban into a mere scheduling issue. Err on the
// side of silence if a paraphrase loses the prohibition altogether.
const ban = /\b(?:auf keinen fall|unter keinen umständen|strikt verboten|under no circumstances|strictly prohibited|must never)\b/iu;
const postponement = /\b(?:erst (?:nach|ab)|(?:verschieb|verleg)(?:e|en)? .+ auf|only after|postpone|delay until)\b/iu;
const exclusion = /\b(?:nicht|kein(?:e|em|en|er|es)?|nie|niemals|verbietet|verbot(?:en)?|untersagt|ausgeschlossen|no|not|never|forbid(?:s|den)?|prohibit(?:s|ed)?)\b/iu;

const passages = row => [row.title, row.excerpt].filter(Boolean);

// The reviewer can see the surrounding board to spot exceptions. If a
// distinctive noun it copies occurs only outside the linked sources, the
// pin could send the reader to the wrong entry. Never infer a new link.
function borrowsTerm([observation, action], cited, context) {
  const words = text => text.match(/(?<!\p{L})\p{Lu}\p{L}{6,}(?!\p{L})/gu) ?? [];
  const original = cited.join(" ").toLowerCase();
  // Two unrelated actions can start with the same imperative.
  const mentioned = words(observation + " " + action.replace(/^\p{L}+\s/u, ""));
  const missing = new Set(mentioned.filter(word => !original.includes(word.toLowerCase())));
  return missing.size > 0 && context.some(row => passages(row).some(text => words(text).some(word => missing.has(word))));
}

// In a comparison with an explicit tolerance, the note must acknowledge
// the margin. For a single integer measurement in the same unit we can
// also rule out a discrepancy, inclusive of the two limits.
const tolerance = /±|\+\/-|\b(?:toleranz(?:en)?|tolerances?|allowed deviation|abweichung(?:en)?\b[^.!?]{0,80}\b(?:erlaubt|zulässig))\b/iu;
const measurement = /(?<![\d.,-])\b(\d{1,9})\s*(mm|millimeter|cm|zentimeter|m|meter|g|gramm|kg|kilogramm|ml|milliliter|l|liter)\b/gu;
const symbols = { millimeter:"mm", zentimeter:"cm", meter:"m", gramm:"g", kilogramm:"kg", milliliter:"ml", liter:"l" };
const measures = text => Array.from(numbers(text).replaceAll("+/-","±").matchAll(measurement),
  ([, value, unit]) => ({ value:Number(value), unit:symbols[unit] ?? unit }));
function ignoresMargin([observation, action], text, other, evidence) {
  if (!tolerance.test(text)) return false;
  const values = facts(text).filter(v => /^\d+(?:[.,]\d+)?$/.test(v));
  if (values.length !== 2) return false;
  const stated = facts(observation);
  // Keep the surrounding text for qualifications, but don't suppress an
  // unrelated fault (e.g. a broken seal) just because a weight is in range.
  const readings = other.flatMap(measures);
  const related = new Set([...values, ...readings.map(m => String(m.value))]);
  // A short quotation can end just before the number it refers to.
  const cited = [text, ...other].flatMap(value => value.replace(/\s+/gu, " ").split(/(?<=[.!?])\s+/u))
    .filter(line => evidence.some(e => line.includes(e.excerpt)));
  if (![...stated, ...facts(action), ...cited.flatMap(facts), ...evidence.flatMap(e => facts(e.excerpt))]
    .some(v => related.has(v))) return false;
  if (!values.every(v => stated.includes(v))) return true;
  const [target, margin] = measures(text);
  // A later search or read can show the same measurement a second time.
  const [actual] = readings;
  if (!margin || margin.value >= target.value || !actual || target.unit !== margin.unit ||
    readings.some(m => m.unit !== target.unit || m.value !== actual.value)) return false;
  return Math.abs(actual.value - target.value) <= margin.value;
}

// These are checks on concrete tokens, not a truth test.
export function supportedDetails(parts, sources, settled, context, evidence) {
  const cited = sources.flatMap(passages);
  const available = new Set(cited.flatMap(facts));
  if (!parts.flatMap(facts).every(n => available.has(n))) return false;
  if (borrowsTerm(parts, cited, context)) return false;
  if (settled?.size !== 1 || new Set(sources.map(row => row.id)).size !== 2) return true;
  const days = text => Array.from(dates(text), d => [d.year, d.month, d.day].join("-"));
  const times = text => facts(text).filter(v => /^\d{1,2}:\d\d$/.test(v));
  const fixed = sources.filter(row => settled.has(row.id)).flatMap(passages);
  const other = sources.filter(row => !settled.has(row.id)).flatMap(passages);
  if (fixed.some(text => ignoresMargin(parts, text, other, evidence))) return false;
  if (fixed.some(text => ban.test(text)) && (!exclusion.test(parts[0]) || postponement.test(parts[1]))) return false;
  return respectsDecision(parts, fixed, other, days) && respectsDecision(parts, fixed, other, times);
}
