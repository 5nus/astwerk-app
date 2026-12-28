// The words of the domain, for server and browser: what an entry can be, which
// states it can have, how two entries relate and what an AI app is called.
// There are topics, what is known (notes, documents, sources) and what is to be
// done (tasks). Which topics there are comes from the subject, never from here.
const KIND = {
  topic: ["Thema", "Themen"], note: ["Notiz", "Notizen"], document: ["Dokument", "Dokumente"], source: ["Quelle", "Quellen"], task: ["Aufgabe", "Aufgaben"],
};
/** What entries were sorted into before. Only the history still shows these; former-kinds.mjs says what became of them. */
const FORMER = { finding: ["Erkenntnis", "Erkenntnisse"], question: ["Frage", "Fragen"], decision: ["Entscheidung", "Entscheidungen"] };
const column = (index) => Object.fromEntries(Object.entries({ ...KIND, ...FORMER }).map(([kind, names]) => [kind, names[index]]));
export const KINDS = Object.keys(KIND);
export const FORMER_KINDS = Object.keys(FORMER);
export const KIND_LABEL = column(0);
export const KIND_PLURAL = column(1);

export const STATUS = ["open", "active", "done"];
export const STATUS_LABEL = { open: "offen", active: "in Arbeit", done: "erledigt" };
export const hasStatus = (kind) => kind === "task";
export const statusLabel = ({ status }) => (status ? STATUS_LABEL[status] ?? status : "");

/** Read from the first entry to the second, and back. */
export const RELATION_LABEL = {
  relates: ["hängt zusammen mit", "hängt zusammen mit"], blocks: ["blockiert", "wird blockiert von"], supports: ["stützt", "wird gestützt von"],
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
