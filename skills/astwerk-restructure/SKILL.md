---
name: astwerk-restructure
description: How to improve or rebuild an existing project, its outline, its texts and how its documents are tied in, and how to move, merge, split or import content without losing anything. Applies when the person asks you to check, tidy up, reorganize or rebuild a project, to merge duplicates, or to bring in larger amounts of text, files or a whole project.
metadata:
  author: Astwerk
  version: "1.0.0"
---

Whoever asks for a better outline wants a clearly better one. All of this belongs to it, and you need not ask again: new topics, another place for any entry, other names and texts for topics, tasks out of notes about something open, and to-do folders. If they ask for less, do only that. If they also want better descriptions, or the project rebuilt, the second part below belongs to it too. Lose nothing on the way.

## The outline

1. Read the outline (view=structure_check) and the entries (view=entries).
2. Work out the whole new outline before you move anything. Go by what the entries are about, not by the topics there are now, and give every entry its home in it, finished ones and sources too.
3. What is still to be done is a task, wherever it stands. Turn each note that asks something, reports a defect nobody is dealing with yet, or says that something should be added or decided, into one: edit it with kind="task", let its title say what to do, such as "Find out whether …", "Decide which …" or "Repair …", keep what its text says and give it the to-do folder that fits its matter. If the text already answers the question, it stays a note, and the title says the answer. A mere idea, "we could …", stays a note too.
4. A topic that stood for a phase or a kind of work, such as "Before the opening" or "Repairs", said something about its tasks. When it goes, put them into a to-do folder of its name: create_folder, then one add_to_folder with all their IDs. Where Astwerk names these steps ready to send, add them to yours. A topic such as "Open questions" leaves no folder behind: its tasks say themselves what is open, and each goes with its matter.
5. Send everything as one apply_project_changes with preview=true. The answer shows the topics as they would be and names what still stands out. Take each remark in turn, put right what holds, and preview again until nothing is left that you would agree with. Then send it without preview.
6. Move an entry instead of writing it anew, so that its ID, history, links and file stay. States stay as they are, and so do other titles and texts unless the person wants those better too. Merge two entries only if the person asked for it: read both and make one readable text of them without dropping facts. Otherwise say at the end what seems to be there twice.
7. Put topics that are empty afterwards into the trash. with_content=true is only for a branch the person wants gone with everything in it. Delete for good only when the person names exactly that.
8. If the person only wants the project checked, or wants to see the new outline first, change nothing and hand it in with suggest_outline: one finding for each thing that makes it hard to find something, with the steps that put it right.
9. When you bring in a longer text, write notes that each explain one matter, and a task for each thing that is to be done, instead of one entry for every line. Transfer large files with stage_upload and compare the checksum before you finish.

## Texts and documents, when these are to become better too

Once the new outline is saved, go through the project topic by topic and read every text, those of finished tasks and of sources too. Rewrite each one that somebody who opens the project for the first time would stumble over. Whoever asked for this expects it of all of them, not of a selection.

1. The first sentence says in everyday words what happens, or what somebody gets, because lists show only that one. What is known follows, in plain words as well, then what is to be achieved. A plain sentence in front of a text that stays a report for specialists is not enough. Steps are whole sentences too: "The preview should name the projects that would be gone", not "Name missing projects in the preview".
2. Every fact stays, and it stays with what it was said about: figures, dates, reasons, conditions, doubts, names, references and where something comes from. What only a specialist needs, such as names of files, functions or fields, stands at the end, each with what it is there for: "The whole project is loaded again in `web/model.js`", not "The file is `web/model.js`". What only the old title said goes into the text when the title changes. Add nothing. A finished task tells what was wrong and what was to be done; if nobody noted the result, leave it at that.
3. The text of a topic speaks of the matter: "Visitors buy their tickets online or at the gate", not "This topic is about tickets". Two to four sentences tell somebody new what it is, what counts in it and, if a neighbour could be meant as well, where the line runs. It does not count what is open, because Astwerk shows that itself.
4. The text of a document, source or picture begins with what one learns from it. Link it with every entry it supports, and name it there with [[#ID]] where it is needed, in a sentence that says what it shows, and only what stands in it.
5. If several entries rest on a document that is not in Astwerk, give it one source of its own at the topic most of them belong to. It says what the document is about as far as the entries tell, its exact name, and that it is not stored here. Link it with all of them.

Before you send a text, hold it against the old one, statement by statement. What was to be done is not done yet, a proposal is not decided, "ask for a correction" is not "correct", and what held for one case still holds only there. Where the new sentence could be taken for something the old one did not say, word it anew.

Send about twenty entries with each call, so that each gets your full attention. The answer names what is still left: texts with half sentences or a beginning only specialists understand, and documents known by their name alone. Take the next twenty of them, and so on, until only those are left that are right as they are. Do not report before that. At the end, view=structure_check shows you once more what is left, and you tell the person if anything is.

Finally, tell the person by which principle the project is arranged now, what went where, and what is left for them to decide. Where undo_project_changes is offered to you, it takes back the last step as long as nothing has changed since.
