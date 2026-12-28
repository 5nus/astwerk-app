# Architecture

Astwerk is one Node.js program with a web page as its interface. The interface runs without a framework or build step. The server uses two MCP SDK packages, Ajv to check input from AI apps, `toml-eslint-parser` to read Codex settings and pdf.js to read PDF files. Where available, `@napi-rs/canvas` draws the pages.

## Ways to start it

| Command | What runs |
|---|---|
| `npm start` (`bin/astwerk.mjs`) | the server on 127.0.0.1, the interface in your browser |
| `npm run desktop` (`src/desktop/main.mjs`) | the same server inside Electron. The page is `astwerk://app/` and talks to it in memory, so no port is open |
| `node bin/astwerk.mjs mcp` | no interface: an AI app starts this and talks to it over stdio |

All of them open the same data folder. SQLite coordinates the processes, and a lock keeps a second interface out.

## Data folder

| Name | Content |
|---|---|
| `astwerk.db` | SQLite: projects, entries, links, versions, events. `src/server/schema.sql` is its format |
| `files/` | attachments, named by their SHA-256 |
| `backups/` | up to 7 daily, 4 weekly and 6 monthly backups |
| `previews/` | what was made from files and web pages, can be deleted |
| `verbindungen/` | the rights of the connected AI apps |

An entry has a kind (topic, note, document, source or task), an optional parent entry and any number of links to other entries (relates, blocks, supports). Topics follow the subject of the project. What still needs to be clarified or decided is a task. When an older workspace opens, `former-kinds.mjs` converts findings, questions and decisions into notes or tasks. It preserves their meaning in the text, a metadata field or a separate note if space runs out. The history keeps the original entries.

## Server

- `database.mjs` runs every change in one transaction and notes which rows it touched. `timeline.mjs` turns that into a version of the project, an index of what changed and an event, before the transaction ends. No change can go past the history.
- `board-api.mjs`, `documents-api.mjs`, `archives-api.mjs`, `backups-api.mjs` and `assistant-api.mjs` hold the addresses of the interface, `http.mjs` serves them. It refuses foreign `Host` and `Origin` headers.
- A save names the revision or the text it was based on. If somebody else was faster, the server answers 409, and the interface shows both versions.
- `reader.mjs` opens PDF, Word, Excel, PowerPoint and picture files in processes of their own, without the right to write files or to start programs.
- `web-fetch.mjs` is the only way to web pages. It checks every address and every redirect, so that no link reaches this computer or its network.
- `backups.mjs` and `restore.mjs` write under another name first and rename when everything has been read back.

## AI apps

`operations.mjs` lists everything an AI app can do. `mcp.mjs` offers these operations as tools, over stdio and at `/mcp` of the local server. `calls.mjs` checks each call against the rights the person gave to this app (`connections.mjs`) and to this project. What an app writes is marked as unreviewed and carries its name. A repeated call with the same `request_id` returns the first result and changes nothing.

How an AI app should work in Astwerk stands in `skills`, in the format of [Agent Skills](https://agentskills.io). `skills.mjs` hands them out, and nobody has to ask for them:

- The core (`astwerk` and `astwerk-writing`) says where things go and how to write. An app gets it when it connects, and once more with the first answer in a conversation, because not every app shows what it got before. Together it stays under 4,000 characters, since some apps cut off the rest.
- What only special work needs, like arranging topics or the history, comes with the first tool it is about.
- `skill-checks.mjs` looks at what was just saved and gives a hint if text was lost, a sentence is only half of one, or a task has no explanation or lies in none of the to-do folders. When texts were worded anew, it also names the figures, names and addresses that stood there and now stand nowhere (`facts.mjs`), and which texts still wait for their turn. It never changes anything.
- `structure.mjs` shows an app the outline of a project before it writes, and what stands out by counting: a list nobody takes in, topics named after a kind of entry, two with nearly the same name. These are hints as well, because an uneven map may be just right.

An AI app can suggest an outline with `suggest_outline`. In `outline-proposals.mjs` the board runs the selected changes in a transaction and rolls it back. The two outlines show the result, including full changed texts, redirected references, links and folder assignments. Confirmation requires the preview key for that workspace generation, project, revision, proposal, selection and plan. Entries affected by edits since the proposal are checked again, including children and references that a merge would change.

Everything Astwerk itself has to say to an app stands in tags that begin with `<astwerk-`, and the core tells the app to follow only that. It is part of the answer itself, behind a text or in the field `from_astwerk` of a JSON answer: an app that calls the tools from a script of its own may never look at anything that comes after the answer. Stored text cannot bring such a tag into an answer: `own-words.mjs` gives it another bracket on the way out and takes it back when the text returns. An app that sends a topic with everything in it to the trash has to say so, otherwise the server refuses and names what is still there.

`work-rules.mjs` serves the board and the MCP tools `work_rules` and `update_work_rules`. Only the board can activate a version. (Whoever can already run programs on your computer can also speak to a board started with `npm start`; the desktop app opens no port for it.) A proposal must not contain anything that does not show on the page, because the person decides about what they read. A pending proposal and the active version number live in the project's review state. Historical AI-authored rules need human confirmation.

`guidance.mjs` puts together what holds in one project: its active rules and its vision. An app gets both with the first answer out of that project, once in a conversation, and again as soon as one of them has changed. A list of projects does not disclose their rules. A stateless connection gets the directions on every direct access. For a browser connection, delivery is recorded only once the relay accepts the answer. A rejected transfer leaves the instructions and removal notices pending.

`conventions.mjs` names the sentences of the bundled skills that a person can replace. `shared/rules.mjs` detects common English and German wording for outline, language and task placement. The controls in Configuration add explicit `@override` or `@keep` lines for other wording and for individual choices. The skills are always handed out whole, since one conversation may touch several projects. The rules of a project therefore say which of these sentences do not apply there, and hints about them stay away. Rules are project text. They cannot change access, integrity checks or confirmation requirements. A personal skill is copied into the project only when the person saves the reviewed text.

For projects with a vision, `vision-check.mjs` checks the final transaction, including task completions inside a batch, outcome records at the implemented or verified stage, and review submissions. `vision_check` contains the current `vision_key`, a literal `reference`, separate `approach` and `result` explanations and `aligned: true`. For `task_progress` the worker provides it with `verify`. Completion checks the worker and the basis again. An edit and subsequent reversal of the vision still invalidates the old comparison.

The board assistant must also supply this comparison before a margin note, filing proposal or description draft can reach the board. The server binds the answer to the snapshot it supplied and keeps the key local. The server verifies the evidence format and freshness. It cannot certify the model's judgment or police work outside Astwerk.

Descriptions use the existing metadata list so copies, history, undo and export keep them. AI writes can supply `description`. The server rejects a new attachment or a long document without a meaningful description, and returns a question about the missing content. Whole-project imports preserve the source entries and report missing descriptions. Access starts disabled. With access, use `inspect_project` with `view=descriptions` to page through outstanding questions. Board uploads stay local until the person asks the assistant for a draft or has separately enabled processing. Text proposals need an exact quotation from the input. Image proposals require a supported model. Neither proposal automatically edits an entry.

`temporary-spaces.mjs` stores the workspace IDs, names, topic IDs and assignments in project review state. Temporary content stays in `temporary_items`, expires as before and is excluded from knowledge history. The directory uses the existing temporary revision. Reassigning a workspace invalidates open dialogs for keeping its entries. These are organizational boundaries within a project. Access remains project-wide.

`connect.mjs` enters Astwerk in the settings of an app: as an extension for Claude Desktop, as a plugin for ChatGPT Desktop, as a server entry for the others. It keeps a copy of the settings before it changes them.

The project assistant (`assistant*.mjs`) works the other way round: Astwerk asks a model and may put its answer as a note at the mind map. It runs through Codex, Claude Code, Ollama or an API key. It is off by default.

The to-do inbox can propose folders from existing topic links locally. The person can ask the assistant for the remaining topics and confirm a selection from a revision-bound preview. Automatic filing requires a separate project grant, the enabled assistant and write access. Commit hooks record pending task and upload IDs in the local assistant configuration. Only the running board processes them, including changes made through MCP while it was closed. Changing the assistant or revoking access invalidates the grant. It is excluded from project exports and cleared on restore.

The model sees bounded excerpts and returns candidate groupings. The server checks IDs, duplicate tasks and verbatim evidence for new tasks, asks the model to verify candidates, then builds a restricted change set itself. It checks access and revision again before committing the task, source link, topics and folders as one undoable step. Existing manual assignments and completed tasks are left intact. The UI shows uncertain assignments for review. Model judgments can be wrong.

`src/relay` is a separate service that passes calls from ChatGPT in the browser to an open Astwerk app. The app contains the other end of it (`browser-chat.mjs`), which is why the service and its tests are here. `chatgptRelay` in `package.json` is empty, so the app offers nothing of it.

## Interface

The browser loads the files of `src/web` as they are, and `src/shared` under `/shared/`. It needs Chrome or Edge 120, Firefox 128 or Safari 17.4. Earlier tests ran the same interface on a server with accounts. What is left of that, like the limits in `src/server/limits.mjs` and `data-central` and `data-staging` in `src/web/core/config.js`, is off in this app.

- State lives in `S` (`core/model.js`), not in the page. Whoever changes it calls `render()`.
- `html` puts markup together and escapes every value. `draw(el, markup)` changes only what differs, so focus, scroll position and typed text stay.
- A button names its action in `data-act`. The part that carries it out registers it in `ACTIONS`.
- `parts.js` loads the parts when they are needed: `board` (mind map and workspaces), `rooms`, `entry`, `files`, `control`, `contents`, `settings`, `shell`.
- `t("…")`, `tn` and `rich` hold the texts, in English in the code and in German in `lang/de`.

## Packages and releases

`npm run package` builds the packages for the system it runs on. `npm run package:local -- dist` builds all eight on Linux, for versions like `0.4.0-beta.1`. It needs these programs in the search path: Wine, 7-Zip, `file`, `zip`, `truncate`, `mkfs.hfsplus`, `fsck.hfsplus`, [`rcodesign`](https://github.com/indygreg/apple-platform-rs), and `hfsplus` and `dmg` from [libdmg-hfsplus](https://github.com/planetbeing/libdmg-hfsplus). Without a display, run it with `xvfb-run -a`.

Pass on Linux packages from `package:local` only. An AppImage from `npm run package` also holds libraries that electron-builder adds and Astwerk does not use, one of them under the GPL.

| Command | What it does |
|---|---|
| `npm run package:check -- dist` | opens every package and compares each file in it with the source |
| `node tools/test-appimage.mjs` | starts the Linux package in `dist` and works with it |
| `node tools/update-rehearsal.mjs` | builds two versions and lets the older one update itself |
| `npm run release -- keygen FILE` | makes a key for signing updates |
| `npm run release -- build --key NAME=FILE` | puts the packages and the signed version file into `release/` |

With each version the workflow [Packages](../.github/workflows/packages.yml) fetches the packages from the download address, installs them on Linux, Windows and macOS, on Intel and ARM, and works with them before Astwerk offers the version.

The installed app reads the version file at `updates.feed` in `package.json` and accepts it only with a signature by one of `updates.keys`. The file names each package with its SHA-256. Nothing is downloaded from an address outside of `updates.downloads`.
