// Finds what is no sentence although it is written like one: "Probe mit zwei
// Verbindungen." It looks for a word that can be the verb of a sentence and in
// doubt takes the sentence for a whole one, because a wrong hint costs more
// than a missed one. German and English only; other languages are left alone.
import { insideFence } from "../shared/markdown-fences.mjs";

const words = (list) => new Set(list.split(" "));
// "in", "an" and "was" stand in both lists: they speak for neither language.
const GERMAN = words("der die das und ist nicht ein eine einer mit für auf zu den dem im in an was von wenn sich es werden wird bei nach aus oder auch noch kein keine beim vom zum zur am bis ohne nur zwei drei wir sie ihr über unter diese diesem diesen dieser dieses");
const ENGLISH = words("the and of to is in that a for on with are not no it was be this when from or an by has as at both two three without only we you they");
/** Languages that share words with those two and would be taken for them. */
const OTHER = words("de het een van le la les et est dans pour que une los las del el il di che della nie się jest och att det ikke og er på não uma");
// Verbs their ending does not give away, or that look like something else.
const VERBS = words("ist sind war waren wäre wären sei seien bin wird werden wurde wurden würde würden hat haben hatte hatten hätte hätten kann können konnte konnten könnte könnten muss müssen musste mussten soll sollen sollte sollten darf dürfen durfte will wollen wollte mag siehe weiß tut baut schaut entstand gehen geben gelten gehört gehörte gehören gehörten gefällt gelang gelingt gewinnt gewinnen genügt genügen geschieht gestaltet gestalten gerät geraten verwenden senden enden beenden wenden zeigen steigen fehlen bleiben stehen liegen passen kosten dauern reichen stimmen klappen hängen heißen brauchen beschreiben erledigen benötigen bestätigen berücksichtigen ermöglichen erscheinen scheinen meinen is are was were be been has have had do does did can could will would shall should may might must need get got go went run ran say said see saw know knew keep kept let make made take took give gave find found show think thought come came become became leave left mean meant set put cut read lost held began wrote broke chose stood fell hid sat won led built sent spent gib lies nimm sieh sprich hilf wirf triff vergiss frag schau prüf mach sag geh komm leg stell zeig schreib such");
// The past of strong German verbs, with any syllable in front: übernahm, verschwand.
const PAST = /(?:gab|ging|stand|lag|blieb|kam|fand|ließ|lief|nahm|las|sah|hieß|hielt|schwand|schien|schrieb|gann|verlor|half|trug|trat|traf|rief|fiel|zog|schlug|sprach|wies|geschah|brach|lud|sank|stieg|wuchs|fuhr|schloss|bot|griff|lieh|zieh|dieh|riet|warf|starb|galt|band|zwang|sprang|sang|trank|maß|aß|bat|trieb|mied|wich|strich|glich|floss|noss|goss|hob|schob|fror|wog|bog|flog|hing|fing|stieß|riss|schnitt|litt|glitt|schritt|gäb|käm|fänd|nähm|läg|säh|stünd)(?:e|en)?$/;
// Words with the ending of a verb that never are one.
const OTHERS = words("nicht mit seit jetzt oft fast erst selbst sonst meist zuerst zuletzt mindestens höchst direkt bekannt unbekannt fest leicht schlecht dicht laut statt samt weit breit bereit insgesamt überhaupt dort recht echt doppelt getrennt heute bitte mitten selten unten zweite dritte letzte nächste rechte echte beste meiste meisten beiden allen einen keinen meinen deinen seinen ihren unseren eigenen anderen weiteren mehreren ersten zweiten dritten letzten nächsten besten rechten guten alten neuen kurzen langen großen kleinen ganzen vollen hohen freien offenen bloßen selben denselben demselben desselben derselben dieselben dessen deren zwischen neben gegen wegen oben außen innen hinten vorn morgen indessen eben schon worden sieben zehn");
// A clause that begins like this cannot stand alone.
const JOINED = words("wer wenn weil dass ob falls sobald solange bevor nachdem während damit obwohl bis if when because while until unless although"), RELATIVE = words("die der das den dem deren dessen was wo wie als which that who where");
const ADJECTIVE = /(?:enden|igen|ischen|lichen|baren|losen|samen|(?<!st)ellen|alen|iven|ierten|(?<!i)eren)$/, PARTICIPLE = /^\p{L}{0,8}ge\p{L}{2,}(?:t|en|te|ten)$/u;
// "Probe mit …" is a jotted noun, "Kläre mit …" a request: before one of these only a known verb counts as one.
const BEHIND_NOUN = words("mit für an am auf aus außerhalb bei beim durch gegen in im innerhalb nach neben ohne per seit über um unter vom von vor während wegen zu zum zur zwischen des der und oder");
const REQUESTS = words("achte antworte arbeite beginne bitte bleibe denke fahre frage gehe greife halte kläre lege melde prüfe rechne schaue sorge stelle suche teste vergleiche verzichte warte wechsle weise");
// An English request begins with its verb: "Open a topic". Most of these are nouns too ("Test with two users").
const COMMAND = /^(?:(?:please|then|just|never|always|first|now|only|do|not)\s+)*(?:(?:look|refer|wait|listen|continue|begin|start|return|work|think|stay|compare)\b|(?:add|answer|ask|avoid|call|change|check|choose|click|close|connect|copy|create|delete|describe|download|draw|drop|enter|explain|export|fill|follow|import|insert|install|leave|link|list|merge|move|name|note|open|pick|press|read|remove|rename|replace|report|save|search|select|send|show|sort|stop|store|tell|test|treat|try|turn|type|update|use|write)\b(?!\s+(?:of|with|for|at|on|in|by|from|and|to|after|before)\b))/i;
const LABEL = /^(?:ursache|grund|problem|lösung|lösungsweg|vorschlag|ziel|ergebnis|befund|folge|status|stand|offen|prüfung|nächster schritt|nächste schritte|cause|reason|solution|fix|proposal|goal|result|finding|impact|next|next steps?):\s+/iu;

/** Of a longer text the beginning tells how it is written. */
const MOST = 50_000;
// After these a dot ends no sentence, nor after a single letter or a day of the month.
const SHORT = "bzw|ca|nr|abs|art|vgl|ggf|evtl|inkl|usw|etc|max|min|std|mio|mrd|dr|prof|vs|no|mr|ms|cf|approx";
export const END = new RegExp(`(?<=[\\p{L}%)]|\\d{3})(?<!(?:^|[^\\p{L}])(?:\\p{L}|${SHORT}))[.!?](?=\\s+[\\p{Lu}\\d]|\\s*$)`, "iu");

/** An address, and the punctuation behind it that belongs to the sentence. */
function address(url) {
  let end = url.length;
  while (end && ".,;:)".includes(url[end - 1])) end--;
  return `Wort${url.slice(end)}`;
}
/** The prose of a Markdown text as sentences: no headings, lists, tables, quotes or code. Each pattern stops at the next sign of its kind, so that no text takes long. */
function sentencesOf(text) {
  const fenced = insideFence(), found = [];
  for (const line of text.slice(0, MOST).split("\n")) {
    if (fenced(line) || /^\s*(?:#|\||>|(?:[-*+]|\d+[.)])\s|$)/.test(line)) continue;
    // What is quoted, linked or code stands in the sentence like a noun.
    const plain = line.replace(/!?\[\[[^[\]]*\]\]|!?\[[^[\]]*\]\([^()]*\)|`[^`]*`|„[^„“]*“|"[^"]*"/g, "Wort").replace(/https?:\S+/g, address).replace(/ ?\([^()]*\)|[*_]/g, "")
      .replace(/(?<=\p{L})n['’]t\b/gu, " do not").replace(/(?<=\p{L})['’](?:re|m|ll|ve|d|s)\b/gu, " is");
    for (const each of plain.split(END)) if (each.trim()) found.push(each.trim());
  }
  return found;
}

function isHalf(sentence, german) {
  const clauses = sentence.replace(LABEL, "").split(/[,;]/).map((clause) => clause.match(/\p{L}+/gu) ?? []).filter(({ length }) => length);
  if (clauses.flat().length < 3 || sentence.endsWith(":") || /^bitte /i.test(sentence)) return false;
  const main = clauses.filter(([first], nth) => !JOINED.has(first.toLowerCase()) && !(nth && RELATIVE.has(first)));
  return !!main.length && !main.some((clause) => (!german && COMMAND.test(clause.join(" "))) || clause.some((word, at) => {
    const low = word.toLowerCase(), small = word === low, end = at === clause.length - 1;
    if (VERBS.has(low) || (german && small && PAST.test(low))) return true;
    // "Not tested" lacks its verb: a sentence would say "was not" or "did not".
    if (!german) return /(?:s|ed)$/.test(low) && clause[at - 1]?.toLowerCase() !== "not";
    // Inside a sentence a capital makes a noun; in front it may be a verb too ("Prüfe …").
    if ((at && !small) || low.length < 4 || OTHERS.has(low) || PARTICIPLE.test(low)) return false;
    if (!small) return /[et]$/.test(low) && !/(?:eine|jede|diese|alle|viele|beide)$/.test(low) && (!BEHIND_NOUN.has(clause[1]) || REQUESTS.has(low));
    // Plural and infinitive look alike. At the end of a clause it is the infinitive of a jotted note.
    return /(?:t|te)$/.test(low) || (!end && low.length > 4 && /(?:en|ern|eln)$/.test(low) && !ADJECTIVE.test(low));
  }));
}

const counted = (tokens, ...lists) => lists.map((list) => tokens.filter((word) => list.has(word)).length), tokensOf = (text) => text.toLowerCase().match(/\p{L}+/gu) ?? [];
/** "de" or "en", whichever the small words of a text speak for. */
export const languageOf = (text) => { const [german, english] = counted(tokensOf(text), GERMAN, ENGLISH); return english > german ? "en" : "de"; };

/** → the sentences of a text and those of them that are none. */
export function halfSentences(text) {
  const all = sentencesOf(text), tokens = tokensOf(text), [german, english, other] = counted(tokens, GERMAN, ENGLISH, OTHER), most = Math.max(german, english);
  // Jotted notes may have no small words at all. Nouns with a capital inside a sentence give away German.
  const nouns = all.flatMap((sentence) => (sentence.match(/\p{L}+/gu) ?? []).slice(1)).filter((word) => /^\p{Lu}\p{Ll}/u.test(word)).length;
  const known = most >= tokens.length * .12 ? other < most : !english && !other && nouns >= tokens.length * .2;
  return { all, half: known ? all.filter((sentence) => isHalf(sentence, german >= english)) : [] };
}
