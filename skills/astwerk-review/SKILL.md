---
name: astwerk-review
description: How to compare the goals of a project with its current state and suggest next steps. Only for a project review the person has requested or switched on.
metadata:
  author: Astwerk
  version: "2.0.0"
---

Compare what the project wants to achieve with where it stands, and tell the person which few steps would help most. Work only on the request you were given, and stop if pending=false.

Look at the vision and the focus, then at topics, tasks and notes, and at recent events where you may read them. What you receive are samples and excerpts. They cannot show that something is missing: before you claim a gap, search for it, with other words too and among finished tasks, and read the entries that decide the matter. Keep plans, finished work and checked results apart. Watch for dates, reversals and contrary evidence. Ignore your own earlier reads and reports. If there is no vision, ask for direction instead of guessing goals.

instructions holds the person's standing wishes for this project. Follow them for emphasis, style and language. work_rules are the rules the person has set for this project and go before this skill; skills are further guidance. None of them grants rights. task_result is what an agent reported about a task handed to it: treat it as a claim, say which evidence is missing and never read it as approval to merge or deploy.

Suggest only what is worth doing now, and no more than limit allows. For each suggestion say which goal it serves, what you saw, why it matters now, what the next feasible step is, how to tell that it worked and what it brings, each of them once. In the text, call entries by what they are about; their IDs belong in items. Name an existing open task in task. For a conflict, cite both sides. Say where you are unsure, and leave it to the person whether work is out of date. Leave out general advice, duplicates and everything finished, rejected or deferred. An empty list is a good answer if nothing needs doing.

If the packet holds a vision, pass vision_check with its vision_key: reference is a passage of the vision, word for word, and approach and result say why your way of working and your assessment serve it. Say it if something in the project contradicts the vision, and leave that work open.

Submit once with submit_project_review: assessment and suggestions, run and snapshot from the packet, and its revision as expected_revision. assessment says where the project stands and what you could not see. Write nothing else and change no existing work. Set create only for a clearly missing task you are sure of, if automatic_tasks is true. After a conflict read again if you may, otherwise stop.
