// Starting points for the vision and the working rules. A template only fills
// the field: every line can be changed, and nothing is saved by choosing one.
import { msg } from "../core.js";

export const TEMPLATES = {
  vision: [{ key: "leitfragen", title: msg("Start with guiding questions"), text: msg("What should be created, for whom, and how will you know it succeeded?"),
    body: msg("In one sentence: what should this project achieve?\n\n## What should be created\n\n## For whom\n\n## Requirements\n\n## What the project is not\n\n## How we recognize success\n") }],
  rules: [
    { key: "software", title: msg("Software development"), text: msg("Branches, tests, review and approval of changes"),
      body: msg("## How we work\n\n- Every change is made on its own branch, never directly on main.\n- Small, self-contained commits with meaningful messages.\n\n## Quality\n\n- All tests run locally before every handover.\n- New features come with their own tests; fixed bugs with a regression test.\n- Add dependencies only after consultation.\n\n## Review and approval\n\n- Changes are read by a second person or instance before merging.\n- Only a human approves merges, deployments and data migrations.\n\n## Handovers\n\n- Whoever interrupts work records: status, next step, what is still open, unverified assumptions.\n") },
    { key: "science", title: msg("Academic work"), text: msg("Evidence, citation, methodology and traceability"),
      body: msg("## Evidence\n\n- Every factual statement refers to a source in the project.\n- Primary sources take precedence over secondary literature.\n- Quotations are taken verbatim and cited with page numbers.\n\n## Citation\n\n- One consistent citation style (e.g. APA 7) in all documents.\n\n## Methodology\n\n- Assumptions, hypotheses and results are marked separately.\n- Deviations from the planned method are recorded with their reasons.\n\n## Review\n\n- Chapters count as finished only after the supervisor has read them.\n- AI apps do not formulate results that are not covered by sources.\n") },
    { key: "research", title: msg("Research"), text: msg("Selecting and assessing sources, documenting the search"),
      body: msg("## Sources\n\n- Preferred: official bodies, specialist literature, original documents.\n- Every source is filed with the date of access.\n\n## Assessment\n\n- For each source, briefly record: who is speaking, with what interest, how current?\n- Contradictory statements are documented side by side, not resolved.\n\n## Documenting the search\n\n- Search terms and collections searched are noted, including unsuccessful ones.\n\n## Approval\n\n- Summaries are read by a human before they are passed on.\n") },
  ],
};
