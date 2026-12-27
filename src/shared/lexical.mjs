// Compares spelling: case, umlauts and accents, German and English word forms,
// typing errors. It knows nothing about meaning; a synonym or a translation is
// a different word here. The search and the duplicate finder both build on it.
const FOLD = { ä: "ae", ö: "oe", ü: "ue", ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d" };

/** Without case, umlauts, accents and typographic signs. It works sign by sign, so a text that contains another still does when both are folded. */
export const fold = (text) => String(text ?? "").normalize("NFC").toLocaleLowerCase("de").replace(/[äöüßæœøłđ]/g, (sign) => FOLD[sign])
  // Latin letters only: in other scripts the marks carry the vowels.
  .normalize("NFD").replace(/([a-z])\p{M}+/gu, "$1").normalize("NFC")
  .replace(/\u00ad/g, "").replace(/[‘’ʼ´]/g, "'").replace(/[“”„«»]/g, '"').replace(/[‐‑‒–—]/g, "-");
/** "ueber" and "uber" meet; "neue" and "quelle" keep their e. */
export const skeleton = (folded) => folded.replace(/(?<![aeiouq])([aou])e/g, "$1");
/** The words of a folded text; "e-mail" also counts as "email". */
export const wordsOf = (folded) => [...folded.match(/[\p{L}\p{N}]+/gu) ?? [], ...(folded.match(/(?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:[-'._][\p{L}\p{N}]+)+/gu) ?? []).map((word) => word.replace(/[-'._]/g, ""))];

export const STOPWORDS = new Set(`der die das den dem des ein eine einen einem einer eines und oder aber ist sind war wird werden mit von vom zu zum zur im in an am auf aus bei fuer fur
ueber uber nach wie als auch es sich nicht noch so um the a an and or but is are was be of to in on at for with from by as it this that not`.split(/\s+/));

// ── Word forms ──────────────────────────────────────────────

const table = (text) => new Map(text.trim().split(/\s+/).map((pair) => pair.split(":")));
// Vowel changes no rule about endings can undo, all in skeleton form.
const STRONG = table(`schied:scheid schrieb:schreib blieb:bleib ging:geh gang:geh gab:geb nahm:nehm nomm:nehm sprach:sprech sproch:sprech
  schloss:schliess traf:treff troff:treff hielt:halt lief:lauf zog:zieh bot:biet wies:weis stand:steh fand:find`);
const PREFIXES = ["", ..."be ent er ver ab an auf aus ein mit vor zu ubr uber unter nach hin her zer hinge ange aufge ausge einge abge vorge zuge mitge nachge".split(" ")];
const IRREGULAR = table(`gefunden:find gewusst:wiss went:go gone:go wrote:writ written:writ made:mak built:build found:find chose:choos chosen:choos
  held:hold kept:keep sent:send ran:run began:begin begun:begin took:tak taken:tak gave:giv given:giv thought:think bought:buy brought:bring said:say told:tell
  knew:know known:know led:lead meant:mean children:child men:man women:woman people:person`);

/** Without the ending, if at least `keep` letters stay. */
const cut = (word, ending, keep) => { const found = ending.exec(word)?.[0] ?? ""; return word.length - found.length >= keep ? word.slice(0, word.length - found.length) : word; };
function german(word) {
  for (let round = 0, before; round < 3 && before !== word; round++) {
    before = word;
    word = cut(word, /(?:ern|em|er|en|es|e)$|(?<=[bdfghklmnrt])s$|(?<=[lr])n$/, 4);
    word = cut(word, /(?:ungen|ung|heit|keit)$/, 4);
    word = cut(word, /(?:et|st|t)$/, 4);
  }
  return word.replace(/ss$/, "s");
}
function english(word) {
  if (word.length >= 5 && /ie[sd]$/.test(word)) word = `${word.slice(0, -3)}y`;
  else if (word.endsWith("sses")) word = word.slice(0, -2);
  else if (word.length >= 4) word = word.replace(/(?<!s)s$/, "");
  const verb = cut(word, /(?:ing|ed)$/, 3);
  word = cut(verb === word ? word : verb.replace(/([bdgmnprt])\1$/, "$1"), /ly$/, 3);
  return cut(word, /e$/, 3);
}

/** The web app shares one memory across all accounts. */
const hosted = globalThis.process?.env?.ASTWERK_ALPHA === "1";
const known = new Map();
/** The stems under which a folded word meets its other forms. German and English rules both apply, for its language is not known. */
export function stems(word) {
  const before = known.get(word);
  if (before) return before;
  const found = new Set();
  if (!/^\p{L}{3,40}$/u.test(word)) found.add(word);
  else {
    const base = skeleton(word);
    for (const form of /^ge\p{L}{3,}(?:t|en)$/u.test(base) ? [base, base.slice(2)] : [base]) {
      const stem = german(form);
      if (IRREGULAR.has(form)) found.add(IRREGULAR.get(form));
      found.add(stem).add(english(form));
      for (const candidate of [form, stem]) for (const prefix of PREFIXES)
        if (candidate.startsWith(prefix) && STRONG.has(candidate.slice(prefix.length))) found.add(german(prefix + STRONG.get(candidate.slice(prefix.length))));
    }
  }
  const list = [...found].filter((stem) => stem.length >= 3);
  if (known.size > (hosted ? 30_000 : 200_000)) known.clear();
  known.set(word, list);
  return list;
}

// ── Typing errors ───────────────────────────────────────────

/** How many a word of this length may have. Numbers are never guessed at. */
export const maxEdits = (word) => (/\p{N}/u.test(word) || word.length < 4 ? 0 : word.length >= 8 ? 2 : 1);
/** Whether two words are at most `max` edits apart; swapped neighbours count as one. */
export function withinEdits(a, b, max) {
  if (a === b) return true;
  if (!max || Math.abs(a.length - b.length) > max) return false;
  // A short word with another first letter is far more often another word than a typo.
  if (a.length <= 5 && a[0] !== b[0] && a[0] !== b[1]) return false;
  let earlier = [], previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], earlier[j - 2] + 1);
    }
    if (Math.min(...row) > max) return false;
    [earlier, previous] = [previous, row];
  }
  return previous[b.length] <= max;
}

// ── Analysed texts ──────────────────────────────────────────

// Reading a text is the expensive part and texts rarely change, so the result
// is kept by content and can never be stale. Only what the last pass did not
// ask for makes room; dropping the oldest would empty the cache during every scan.
const ROOM = hosted ? 2_000_000 : 24_000_000;
const texts = new Map();
let stored = 0, pass = 0, swept = 0;
/** Marks the start of one search or comparison. */
export const newPass = () => { pass++; };
function hasRoom(size) {
  if (stored + size > ROOM && swept !== pass) {
    swept = pass;
    for (const [text, analysis] of texts) if (analysis.pass < pass - 1) { texts.delete(text); stored -= text.length; }
  }
  return stored + size <= ROOM;
}

/** { folded, skeleton, line: its words in skeleton form between spaces, set: word → count, stems: stem → count, length } */
export function analyze(text) {
  text = String(text ?? "");
  const before = texts.get(text);
  if (before) { before.pass = pass; return before; }
  const folded = fold(text), words = wordsOf(folded), set = new Map(), forms = new Map();
  for (const word of words) set.set(word, (set.get(word) ?? 0) + 1);
  for (const [word, count] of set) for (const stem of stems(word)) forms.set(stem, (forms.get(stem) ?? 0) + count);
  const analysis = { folded, skeleton: skeleton(folded), line: ` ${skeleton(words.join(" "))} `, set, stems: forms, length: words.length, pass };
  if (hasRoom(text.length)) { texts.set(text, analysis); stored += text.length; }
  return analysis;
}
