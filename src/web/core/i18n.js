// The languages of the interface. The English text in the code is the key, and
// lang/de.js holds the German ones. The server answers in German, the language
// connected AI apps read; lang/server.js holds the English for that. Only the
// catalog of the chosen language is loaded. What people wrote stays as it is.
import { put, raw } from "./dom.js";
import { publicView } from "./config.js";

export const LANGUAGES = { en: "English", de: "Deutsch" };
const KEY = "astwerk:lang";
const known = (value) => (Object.hasOwn(LANGUAGES, value ?? "") ? value : null);
const catalog = async (name) => (name === "de" ? { texts: (await import("../lang/de.js")).default } : { texts: {}, english: (await import("../lang/server.js")).english });

function chosen() {
  if (publicView) return "en";
  try { return known(globalThis.ASTWERK_LANG ?? localStorage.getItem(KEY)) ?? "en"; } catch { return "en"; }
}
let current = chosen(), { texts, english } = await catalog(current);

export const language = () => current;
export const locale = () => (current === "de" ? "de-DE" : "en-US");

const fill = (text, vars) => (vars ? text.replace(/\{(\w+)\}/g, (all, name) => (Object.hasOwn(vars, name) ? vars[name] : all)) : text);
const find = (key, source = key) => texts[key] ?? source;

export const t = (text, vars) => fill(find(text), vars);
/** The same English word can need two German ones: t("Open") the verb, tc("state", "open") the condition. */
export const tc = (context, text, vars) => fill(find(`${context}|${text}`, text), vars);
/** One or many, both as whole phrases; {n} is the formatted count. */
export const tn = (count, one, many, vars) => fill(find(count === 1 ? one : many), { n: formatNumber(count), ...vars });
/** A text with markup of its own. Its values are escaped like those of html``. */
export const rich = (text, vars = {}) => raw(fill(find(text), Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, put(value)]))));
/** Marks a text in a constant that is translated with t() where it is shown. */
export const msg = (text) => text;
/** A message of the server in the interface language. An unknown one stays as it was sent. */
export const serverText = (message) => (english && typeof message === "string" ? english(message) : message);

// Intl objects are costly, so each is made once per language.
const formats = new Map();
function format(Type, options, value) {
  const key = `${Type.name}:${current}:${JSON.stringify(options)}`;
  if (!formats.has(key)) formats.set(key, new Type(locale(), options));
  return formats.get(key).format(value);
}
export const formatNumber = (value, options) => format(Intl.NumberFormat, options, value);
export const formatDate = (value, options) => format(Intl.DateTimeFormat, options, new Date(value));
export const formatDay = (value, options = { day: "numeric", month: "long", year: "numeric" }) => formatDate(value, options);
export const formatDateTime = (value) => formatDate(value, { dateStyle: "medium", timeStyle: "medium" });

function announce() {
  const root = globalThis.document?.documentElement;
  if (!root || publicView) return;
  root.lang = current;
  // Pages a server renders itself cannot read the storage.
  if (location.protocol.startsWith("http")) document.cookie = `astwerk_lang=${current}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
async function apply(next) {
  if (next === current) return;
  ({ texts, english } = await catalog(next));
  current = next;
  announce();
  document.dispatchEvent(new Event("astwerk:language"));
}
export function setLanguage(next) {
  if (!known(next)) return;
  try { localStorage.setItem(KEY, next); } catch { /* only this page */ }
  return apply(next);
}
announce();
// Another window of the same browser changed the language.
globalThis.addEventListener?.("storage", (e) => { if (e.key === KEY && !publicView) apply(known(e.newValue) ?? "en"); });
