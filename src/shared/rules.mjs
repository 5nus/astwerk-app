// Only editorial conventions are replaceable. Access, approvals, provenance
// and integrity are never a matter of preference. Explicit choices work in
// any language. Conservative hints cover common German and English wording.
import { invisible } from "./own-words.mjs";

/** HTML text areas use LF. Parse the same lines in stored versions, drafts and packets. */
export const ruleLines = text => text.replace(/\r\n?/g, "\n");
// Keep visible emoji sequences intact, including their joiners and variation selectors.
const seen = /\p{Emoji}[\uFE0E\uFE0F]?(?:\u200D\p{Emoji}\uFE0F?)*|[\n\r\t]/u;
const signs = new RegExp(seen.source + "|(" + invisible.source + ")", "gu");
export const visibleRules = (text, remove = false) => text.replace(signs, (sign, hidden) => {
  if (!hidden) return sign;
  return remove ? "" : "⟦U+" + sign.codePointAt(0).toString(16).toUpperCase().padStart(4, "0") + "⟧";
});
/** So much empty room that whoever reads takes the text for finished and misses the rest. */
export function gapes(body) {
  let empty = 0;
  return ruleLines(body).split("\n").some(line => { empty = line.trim() ? 0 : empty + 1; return empty >= 4 || /\s{40}/u.test(line); });
}

export const replaceable = ["outline", "language", "placement", "titles", "prose", "citations", "grouping", "task-format"];
const outline = /(?:^|\n)[ \t]*(?:#{1,6}\s*)?(?:Gliederung|Dokumentstruktur|(?:document(?:ation)? )?outline)(?: +(für|der|for|of)\b[^\n:]*)?\s*(?::|\n)\s*\S/iu;
const prescribedOutline = /(?:feste|folgende|vorgegebene|eigene)\s+(?:Dokument)?gliederung|(?:fixed|following|custom|required)\s+(?:document(?:ation)? )?(?:structure|outline|template)/iu;
const language = /\b(?:auf|in)\s+(?:einfach(?:em|en)? |plain )?(?:deutsch|englisch|französisch|spanisch|italienisch|portugiesisch|niederländisch|polnisch|türkisch|arabisch|japanisch|chinesisch|russisch|ukrainisch|german|english|french|spanish|italian|portuguese|dutch|polish|turkish|arabic|japanese|chinese|russian|ukrainian)\b/iu;
const reply = /\b(?:antwort\w*|schreib\w*|repl(?:y|ies)|respond|write|answer\w*)\b/iu;
function prescribesLanguage(sentence) {
  if (/^\s*(?:sprache|language)\s*:\s*\p{L}/iu.test(sentence)) return true;
  const mention = language.exec(sentence);
  if (!mention) return false;
  // "Antworte auf Deutsch" and "kurz auf Deutsch zu antworten".
  return reply.test(sentence.slice(Math.max(0, mention.index - 60), mention.index)) ||
    /^\s+(?:zu\s+)?(?:antworten|schreiben|reply|respond|write|answer)\b/iu.test(sentence.slice(mention.index + mention[0].length));
}
// By default a task goes to its topic. Only another place is a rule of its own.
const placement = /\b(?:Aufgaben?|To-dos?|Tasks?)\b[^\n.]{0,60}(?:\bProjektebene\b|\b(?:oberste[nr]?|erste[nr]?) Ebene\b|\b(?:project|top) level\b|\bparent\s*=\s*null\b)/iu;
const directive = /^[ \t]*@(override|keep)[ \t]+([\w-]+)[ \t]*$/;
export function overrides(text) {
  text = ruleLines(text);
  const personal = new Set(), choices = new Map();
  if (outline.test(text)) personal.add("outline");
  for (const line of text.split("\n")) {
    const control = directive.exec(line);
    if (control) choices.set(control[2], control[1]);
    for (const sentence of line.split(/[.!?]/)) {
      if (/\b(?:nicht|kein(?:e|en|em|er|es)?|nie|no|not|never|don’t|don't)\b/iu.test(sentence)) continue;
      if (prescribedOutline.test(sentence)) personal.add("outline");
      if (prescribesLanguage(sentence)) personal.add("language");
      if (placement.test(sentence)) personal.add("placement");
    }
  }
  return replaceable.filter(key => choices.has(key) ? choices.get(key) === "override" : personal.has(key));
}

/** The rules as somebody reads them. Which defaults they replace is said in words. */
export const withoutChoices = (text) => ruleLines(text).split("\n").filter(line => !directive.test(line)).join("\n");
/** Add a directive only where it changes the inferred choice. */
export function chooseConvention(text, key, replace) {
  const without = ruleLines(text).split("\n").filter(line => directive.exec(line)?.[2] !== key).join("\n");
  if (overrides(without).includes(key) === replace) return without;
  return [without, "@" + (replace ? "override" : "keep") + " " + key].filter(Boolean).join("\n");
}
