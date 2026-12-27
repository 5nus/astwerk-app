// Defects on this side of the app. They stay in this window until it closes;
// Help shows them to whoever wants to report a problem (shell/help.js).
import { problemLog } from "../../shared/problems.mjs";

export const problems = problemLog();
/** A refusal of the server and a message written for people are none. */
export function noteDefect(error) {
  if (error instanceof Error && error.status === undefined && !["Error", "AbortError"].includes(error.name)) problems.note(error);
}
globalThis.addEventListener?.("error", ({ error }) => noteDefect(error));
globalThis.addEventListener?.("unhandledrejection", ({ reason }) => noteDefect(reason));
