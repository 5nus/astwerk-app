// Project excerpts keep their 100 kB limit. Rules and vision (16k each),
// prompt (2k), four selected skills and the writing standard (6k each)
// can add 64k UTF-16 units. Even six bytes per unit in JSON fit in 512 KiB.
import { foreign } from "../shared/own-words.mjs";

const MATERIAL = 100_000, TOTAL = 512 * 1024;
export function fitsReview(packet, sending = false) {
  const bytes = value => {
    const text = JSON.stringify(value);
    return Buffer.byteLength(sending ? foreign(text) : text);
  };
  const { work_rules, vision, instructions, skills, standard, ...material } = packet;
  return bytes(material) <= MATERIAL && bytes(packet) <= TOTAL;
}

// Claude Code takes the system prompt in a single argument. Leave room
// for the adapter's prefix and, on Windows, the rest of the command line.
export function fitsClaudePrompt(text, platform = process.platform) {
  return platform === "win32" ? JSON.stringify(text).length <= 30_000 : Buffer.byteLength(text) <= 127 * 1024;
}

/** Leave the task, evidence and all instructions intact. Only optional
 * history can go, with a visible indication to the reader. A failure still
 * identifies the run so the companion can close it without asking a model. */
export function forCompanion(packet) {
  if (fitsReview(packet, true)) return packet;
  const { events, previous, summary, days, ...rest } = packet;
  const brief = { ...rest, history_truncated: true, summary_truncated: true };
  if (fitsReview(brief, true)) return brief;
  return { project: packet.project, run: packet.run, too_large: true };
}
