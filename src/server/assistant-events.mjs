// Report repeated MCP errors only in projects the board assistant is allowed to read.
// No text or client identifiers are selected or sent to a model.
import { INLINE_FILES, OPERATIONS } from "./operations.mjs";

const tools = new Set([...OPERATIONS, INLINE_FILES].map(({ name }) => name));

export function toolIssues(db) {
  // Switching off keeps the selected projects for next time. Their enabled flags alone are not consent.
  if (!db.get(`SELECT 1 FROM assistant_config WHERE json_extract(settings, '$.enabled') = 1 AND json_extract(settings, '$.read') = 1`)) return [];
  const projects = db.all(`SELECT p.id FROM projects p JOIN assistant_state s ON s.project_id = p.id
    WHERE s.enabled = 1 AND p.trashed_at IS NULL AND p.archived_at IS NULL AND p.ai_access <> 'none'`);
  const issues = [], now = Date.now(), since = new Date(now - 86_400_000).toISOString(), until = new Date(now).toISOString();
  for (const { id: project } of projects) {
    // Limit the index scan first, including board events. A different outcome from
    // any client for this same tool ends its streak, even at the same timestamp.
    const calls = db.all(`SELECT operation, outcome, json_extract(data, '$.errorStatus') AS status
      FROM (SELECT id, at, operation, outcome, data FROM history_events
        WHERE project_id = ? AND at BETWEEN ? AND ? ORDER BY at DESC, id DESC LIMIT 100)
      WHERE json_extract(data, '$.channel') = 'mcp' ORDER BY at, id`, project, since, until);
    const latest = new Map();
    for (const { operation: tool, outcome, status } of calls) {
      if (!tools.has(tool)) continue;
      const code = status === 400 ? "tool-input" : status === 409 ? "tool-conflicts"
        : Number.isInteger(status) && status >= 500 && status < 600 ? "tool-errors" : null;
      if (outcome !== "error" || !code) {
        latest.delete(tool);
        continue;
      }
      const last = latest.get(tool);
      latest.set(tool, { project, tool, code, count: last?.code === code ? last.count + 1 : 1 });
    }
    for (const issue of latest.values()) if (issue.count >= 3) issues.push(issue);
  }
  return issues;
}
