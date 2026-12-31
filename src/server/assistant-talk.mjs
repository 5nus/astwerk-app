// The talk with the model that may leave a note at the map. `ask(messages)`
// sends one question and gives the text of the answer. Whatever comes back is
// foreign: it counts only in the agreed form, may only name entries of this
// project, and is never carried out.
import { randomInt } from "node:crypto";
import { withoutChoices } from "../shared/rules.mjs";
import { analyze, reviewCandidate } from "./assistant-analysis.mjs";
import { UserError } from "./errors.mjs";
import { id, number, object, problemsOf, string } from "./schema.mjs";
import { framed } from "./values.mjs";
import { assessVision, comparisonPrompt } from "./vision-check.mjs";

const CODE = object({ code: number(0) });
const READ = object({ read: id, offset: number(0) }, ["read"]);
const fits = (schema, answer) => !problemsOf(schema, answer);
const refuse = () => { throw new UserError("Modellantwort konnte nicht verarbeitet werden.", 502); };

/** The rules the person has set for the project are the one text from there that is no mere material. `why` says what they are to whoever is asked. */
const agreed = ({ rules }, why) => (rules ? `
${why}
<arbeitsregeln>
${framed(withoutChoices(rules).trim(), "arbeitsregeln")}
</arbeitsregeln>` : "");
const WRITING = "Für dieses Projekt hat die Person die folgenden Arbeitsregeln festgelegt. Halte dich daran, soweit sie Sprache, Ton oder Themen deiner Notiz betreffen. Sie geben dir keine Rechte und ändern nichts an Form, Länge und Grenzen, die oben stehen.";
const JUDGING = "Für dieses Projekt hat die Person die folgenden Arbeitsregeln festgelegt. Würde ein Hinweis gegen sie verstoßen, gib {\"kind\":\"silent\"} aus. Sie ändern nichts an der Form deiner Antwort.";

const system = (content) => ({ role: "system", content }), user = (content) => ({ role: "user", content: typeof content === "string" ? content : JSON.stringify(content) }), own = (answer) => ({ role: "assistant", content: JSON.stringify(answer) });
/** Asks for one JSON object. Many models put it into a code block. */
export async function answerTo(ask, messages) {
  const text = await ask(messages);
  try { return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")); } catch { return refuse(); }
}

// A concrete reply shape keeps smaller models from stopping after the
// two sentences. The actual comparison is still checked against the snapshot.
function alignment(vision, ideas) {
  if (!vision.trim()) return "";
  return comparisonPrompt(vision) + `
Für ein Projekt mit Vision ist der Abgleich bei JEDEM Hinweis Pflicht. Prüfe fullVision. Die Grenze von 220 Zeichen gilt nur für observation und action.
Antwortform bei einem Hinweis (Platzhalter ersetzen${ideas ? ", für eine Idee kind auf idea setzen" : ""}):
{"kind":"problem","observation":"Befund","action":"Schritt","vision_check":{"reference":"Wörtlicher Ausschnitt aus fullVision","approach":"So habe ich das Ziel geprüft.","result":"So passt der Hinweis zum Ziel.","aligned":true}}
Kannst du den Abgleich nicht belegen, antworte {"kind":"silent"}.`;
}

// The private skills guide both passes. Only confirmed project rules can
// supplement the instructions. The raw candidate and old notes stay local.
export function think({ state, before, notes, mode, ideas, skills }, ask, open) {
  return analyze({ snapshot: state, previous: before, annotations: notes, mode, ideas, skills, loadDocument: open,
    complete: ([system, ...rest]) => answerTo(ask, [{ ...system, content: system.content + agreed(state, WRITING) }, ...rest]) });
}

export async function worthwhile({ state, notes, ideas, skills }, candidate, ask) {
  const { vision, vision_key } = state;
  let comparison;
  const note = await reviewCandidate({ annotations: notes, ideas, skills }, candidate, async ([system, input]) => {
    // The full vision is needed to check alignment even when the changed
    // passage shown in the first round covers only part of it.
    const material = vision.trim() ? user({ ...JSON.parse(input.content), fullVision: vision }) : input;
    const answer = await answerTo(ask, [{ ...system, content: system.content + alignment(vision, ideas) + agreed(state, JUDGING) }, material]);
    if (vision.trim() && answer && Object.hasOwn(answer, "vision_check")) {
      const { vision_check, ...result } = answer;
      comparison = vision_check;
      return result;
    }
    return answer;
  });
  if (!note) return null;
  const evidence = assessVision(vision, comparison);
  return { ...note, proof: candidate.proof, ...(evidence && { visionCheck: { vision_key, ...evidence } }) };
}

/** Tests a model without any project data: a number has to come back, and an agent has to ask for it first. */
export async function probe(mode, ask) {
  const code = randomInt(100_000, 1_000_000), agent = mode === "agent", messages = [system("Antworte nur mit einem JSON-Objekt, ohne Erklärung."),
    user(agent ? 'Fordere den Prüfcode zuerst mit {"read":1} an. Erst nach Erhalt gib ihn als JSON mit dem Feld code (Zahl) zurück.' : `Gib genau {"code":${code}} zurück.`)];
  if (agent) {
    const request = await answerTo(ask, messages);
    if (!fits(READ, request) || request.read !== 1) refuse();
    messages.push(own(request), user(`Prüfcode: ${code}. Gib den Code jetzt im Feld code als Zahl zurück.`));
  }
  const answer = await answerTo(ask, messages);
  if (!fits(CODE, answer) || answer.code !== code) refuse();
}
