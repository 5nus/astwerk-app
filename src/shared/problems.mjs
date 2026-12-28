// Defects in a form a person can pass on: what kind of error, where in the
// code of Astwerk, and when. A message may quote a project, a folder of this
// computer or an address, so only wordings known to hold none of them are
// shown. The app and its window each keep the last few in memory. Nothing is
// stored or sent.

const PLACES = 3;
/** What the engine and the database say about code. A name in quotes is one from the code, as far as its spelling tells. */
const KNOWN = [
  /^Cannot (?:read|set) properties of (?:undefined|null)(?: \((?:reading|setting) '(?:[a-z_$][\w$]*|\d+)'\))?$/,
  /^[\w$.]+ is not (?:a function|a constructor|defined|iterable)$/,
  /^Cannot access '[\w$]+' before initialization$/,
  /^(?:Assignment to constant variable\.|Maximum call stack size exceeded|Invalid (?:array|string) length|Failed to fetch|Load failed)$/,
  /^(?:database is locked|database or disk is full|disk I\/O error|database disk image is malformed|attempt to write a readonly database|unable to open database file)$/,
  /^(?:UNIQUE|NOT NULL|CHECK|FOREIGN KEY) constraint failed(?:: \w+\.\w+(?:, \w+\.\w+)*)?$/,
  /^Fenster beendet: [a-z-]+ \(-?\d+\)$/,
];
/** The beginnings of lines Astwerk writes itself, before it quotes a reason. */
const OWN = /^(?:Temporäre Inhalte|Astwerk konnte eine alte Sicherung nicht entfernen|Die tägliche Sicherung ist fehlgeschlagen)(?!\w)/;
const CODES = /\b(?:EACCES|EBUSY|ECONNREFUSED|ECONNRESET|EEXIST|EIO|EISDIR|EMFILE|ENOENT|ENOSPC|ENOTDIR|ENOTEMPTY|ENOTFOUND|EPERM|EROFS|ETIMEDOUT|EXDEV)\b/;

const known = (message) => (KNOWN.some((pattern) => pattern.test(message)) ? message : null);
/** Where a line of a stack points to, as a path inside of Astwerk. */
function placeIn(line) {
  const [, origin, file, row, column] = /(?:(astwerk:\/\/app|https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+)\/)?([\w@.+~%-]+(?:[/\\][\w@.+~%-]+)*\.m?js):(\d+):(\d+)/.exec(line) ?? [];
  if (!file) return null;
  // A checkout in /app or a numbered directory is a file path, not a browser origin.
  const path = file.replaceAll("\\", "/"), [, own] = /^.*app\.asar\/(.+)$/.exec(path) ?? /^.*\/((?:src|bin)\/.+)$/.exec(`/${path}`) ?? [];
  return `${origin ? path : own ?? path.split("/").at(-1)}:${row}:${column}`;
}
export function describeProblem(problem) {
  if (!(problem instanceof Error)) {
    const line = String(problem);
    return known(line) ?? [OWN.exec(line)?.[0], "…", CODES.exec(line)?.[0]].filter(Boolean).join(" ");
  }
  const { name, code, errcode, message, stack } = problem, isCode = (part) => Number.isInteger(part) || (typeof part === "string" && /^[A-Z][A-Z0-9_]{2,60}$/.test(part));
  const kind = [/^\w{1,60}$/.test(name) ? name : "Error", ...[code, errcode].filter(isCode)].join(" ");
  const places = String(stack ?? "").split("\n").map(placeIn).filter(Boolean).slice(0, PLACES), told = known(String(message));
  return `${kind}${told ? `: ${told}` : ""}${places.length ? ` (${places.join(" < ")})` : ""}`;
}

/** Keeps the latest problems; one that repeats itself is counted. */
export function problemLog(limit = 10) {
  const kept = [];
  return {
    note(problem) {
      let text;
      try { text = describeProblem(problem); } catch { text = "?"; }
      const before = kept.findIndex((each) => each.text === text), times = before < 0 ? 1 : kept.splice(before, 1)[0].times + 1;
      kept.push({ at: new Date().toISOString(), text, times });
      if (kept.length > limit) kept.shift();
    },
    list: () => kept.map((each) => ({ ...each })),
  };
}
