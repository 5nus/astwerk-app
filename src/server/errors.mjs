// Errors a caller may see. Everything else is a defect: logged, and answered
// as an internal error without its text.
const ACTION = {
  REVISION_CONFLICT: "refresh", PERMISSION_DENIED: "request_access", INVALID_INPUT: "correct_input", CONFIRMATION_REQUIRED: "ask_human",
  IDEMPOTENCY_CONFLICT: "new_request", TEMPORARY_FAILURE: "retry", INTERNAL_ERROR: "stop",
};
const codeOf = (status) => ([401, 403].includes(status) ? "PERMISSION_DENIED" : [429, 502, 503, 504].includes(status) ? "TEMPORARY_FAILURE" : "INVALID_INPUT");

export class UserError extends Error {
  constructor(message, status = 400, code = codeOf(status), details = undefined) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export const missing = (message) => new UserError(message, 404);
export const conflict = (message, revision, target) =>
  new UserError(message, 409, "REVISION_CONFLICT", { current_revision: revision, ...target });

/** What a caller learns of any error. A busy database passes, a full disk can be cleared; everything unexpected keeps its text to itself. */
export function operational(error) {
  if (error instanceof UserError) return error;
  if ([5, 6].includes(error.errcode & 255) || ["TimeoutError", "AbortError"].includes(error.name))
    return new UserError("Vorübergehend nicht verfügbar. Mit derselben Kennung wiederholen.", 503);
  if (["ENOSPC", "EDQUOT"].includes(error.code) || (error.errcode & 255) === 13) return new UserError("Auf dem Datenträger ist nicht genug Platz.", 507);
  return Object.assign(new UserError("Interner Fehler", 500, "INTERNAL_ERROR"), { cause: error });
}
export function describeError(error) {
  const { status, code, message, details } = operational(error);
  return { status, body: { error: status === 500 ? "Interner Fehler" : message, code, action: ACTION[code], message, ...(details && { details }) } };
}
/** A change to an entry names the state it was made on. */
export function checkItem(item, expected) {
  if (expected !== item.item_revision) throw conflict("Eintrag erneut lesen und expected_revision aus item_revision verwenden.", item.item_revision,
    { id: item.id, project: item.project, updated: item.updated });
}
