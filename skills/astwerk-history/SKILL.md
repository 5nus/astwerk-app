---
name: astwerk-history
description: How to answer questions about the development of a project from its saved versions, read-only. Use it only when the person asks how something developed and has allowed access to the history. Questions about the current state belong to the regular astwerk skill.
metadata:
  author: Astwerk
  version: "2.0.0"
---

Use the version history only when the person asks how something developed. For the current state, read the entries themselves. Change nothing.

The history shows what was saved in Astwerk and when. It is no record of conversations or thoughts, and it gives a reason only where a text contains one.

1. Settle the project, the period and the question. Read "last week" in the person's time zone and name the dates you used.
2. Look at the coverage first. Version 1 with trigger=initial is the state in which recording began. It does not show when its contents were written.
3. Begin with history_changes, filtered by period, kind, operation or entry. Follow one entry with history_item and compare two states with history_compare. Load a whole state with history_snapshot only if nothing else answers the question. Read on as long as there are further pages.
4. Keep creating, changing, moving, deleting and restoring apart. A renamed or restored entry is no new idea, and a deleted one has not necessarily been rejected. Count every entry once.

For the course of a single topic, use get_project_journal_context with view=development and within.

Answer the question first, and leave out what nobody asked. Name the entry and the date for every statement, and mark what you conclude yourself. Give version numbers only if the person wants to look something up. Say which period you searched and what is missing. Finding nothing is an answer too: say what you looked for. Never fill a gap with the current state.

Times are UTC; a plain date is read in coverage.timeZone. Changes the person makes to one entry within two minutes form one version. The scratchpad, review marks and access settings are not recorded, and a project deleted for good has no history.
