// The words of the domain, for server and browser: what an entry can be, which
// states it can have, how two entries relate and what an AI app is called.
const KIND = {
  topic: ["Thema", "Themen"], note: ["Notiz", "Notizen"], document: ["Dokument", "Dokumente"], source: ["Quelle", "Quellen"],
  finding: ["Erkenntnis", "Erkenntnisse"], question: ["Frage", "Fragen"], decision: ["Entscheidung", "Entscheidungen"], task: ["Aufgabe", "Aufgaben"],
};
const column = (index) => Object.fromEntries(Object.entries(KIND).map(([kind, names]) => [kind, names[index]]));
export const KINDS = Object.keys(KIND);
export const KIND_LABEL = column(0);
export const KIND_PLURAL = column(1);

export const STATUS = ["open", "active", "done"];
export const STATUS_LABEL = {
  task: { open: "offen", active: "in Arbeit", done: "erledigt" },
  question: { open: "offen", active: "in Klärung", done: "beantwortet" },
  decision: { open: "vorgeschlagen", active: "in Diskussion", done: "entschieden" },
};
export const hasStatus = (kind) => Object.hasOwn(STATUS_LABEL, kind);
export const statusLabel = ({ kind, status }) => (status ? STATUS_LABEL[kind]?.[status] ?? status : "");

/** How well a finding or decision holds; unset means nobody has said. */
export const CERTAINTY = ["confirmed", "uncertain", "outdated"];
export const hasCertainty = (kind) => kind === "finding" || kind === "decision";

/** Read from the first entry to the second, and back. */
export const RELATION_LABEL = {
  relates: ["hängt zusammen mit", "hängt zusammen mit"], blocks: ["blockiert", "wird blockiert von"],
  supports: ["stützt", "wird gestützt von"], contradicts: ["widerspricht", "wird widersprochen von"],
};
export const RELATIONS = Object.keys(RELATION_LABEL);

/** An AI app by the name people use: "ChatGPT Desktop" is ChatGPT. */
export const appLabel = ({ name }) => name.replace(/ (?:\(.*\)|Desktop)$/, "");

/** Siblings: placed ones by their place, then topics, then by age. */
export function byPosition(a, b) {
  const places = [a, b].map((entry) => entry.position ?? Infinity);
  if (places[0] !== places[1]) return places[0] < places[1] ? -1 : 1;
  return Number(b.kind === "topic") - Number(a.kind === "topic") || a.id - b.id;
}
