// The parts of the working standard a person may replace by rules of their
// own, each with the sentences that say it in the bundled skills. Where they
// are left out, the rest of the paragraph stays, and so does everything about
// rights and about losing nothing.
import { replaceable } from "../shared/rules.mjs";

export const conventions = {
  outline: ["A list is only for things of the same kind."],
  language: ["Use the person's language."],
  placement: ["Tasks need a parent too.", "parent=null is for the project as a whole."],
  titles: ["Titles are short and say the matter as you would tell it, without codes or test numbers."],
  prose: ["Write complete sentences and connect them as they were meant: because, so, but, after that."],
  citations: ["Link it with every entry it supports, and name it there with [[#ID]] where it is needed, in a sentence that says what it shows, and only what stands in it."],
  grouping: ["When something changes, work it into the entry that covers it and check off tasks it settles.", "No report and no second entry beside an old one; the history keeps what was there."],
  "task-format": ["Somebody else must be able to do it without this conversation: the title says what to do, the text what it is about, what is known and what is to be achieved."],
};

/** A bundled skill without what has been replaced. Others are left as somebody wrote them. */
export function adapted(skill, replaced = replaceable) {
  if (skill.origin !== "native") return skill;
  let { body } = skill;
  for (const key of replaced) for (const sentence of conventions[key]) {
    const at = body.indexOf(sentence);
    if (at < 0) continue;
    // Remove only the adjacent separator, never indentation, code or other whitespace.
    const end = at + sentence.length;
    const separator = body.startsWith("\n\n", end) && (at === 0 || body[at - 1] === "\n") ? 2 : body[end] === " " ? 1 : 0;
    body = body.slice(0, separator || body[at - 1] !== " " ? at : at - 1) + body.slice(end + separator);
  }
  return { ...skill, body };
}
