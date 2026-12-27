# Architecture

Astwerk is one Node.js program with a web page as its interface. It has no framework, no build step and four runtime dependencies: the server parts of the MCP SDK, Ajv for checking the input of AI apps, and pdf.js for PDF files, with `@napi-rs/canvas` to draw their pages where it is available.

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

An entry has a kind (topic, note, document, source, finding, question, decision, task), a parent topic and any number of links to other entries (relates, blocks, supports, contradicts).

## Server

- `database.mjs` runs every change in one transaction and notes which rows it touched. `timeline.mjs` turns that into a version of the project, an index of what changed and an event, before the transaction ends. No change can go past the history.
- `board-api.mjs`, `documents-api.mjs`, `archives-api.mjs`, `backups-api.mjs` and `assistant-api.mjs` hold the addresses of the interface, `http.mjs` serves them. It refuses foreign `Host` and `Origin` headers.
- A save names the revision or the text it was based on. If somebody else was faster, the server answers 409, and the interface shows both versions.
- `reader.mjs` opens PDF, Word, Excel, PowerPoint and picture files in processes of their own, without the right to write files or to start programs.
- `web-fetch.mjs` is the only way to web pages. It checks every address and every redirect, so that no link reaches this computer or its network.
- `backups.mjs` and `restore.mjs` write under another name first and rename when everything has been read back.

## AI apps

`operations.mjs` lists everything an AI app can do. `mcp.mjs` offers these operations as tools, over stdio and at `/mcp` of the local server. `calls.mjs` checks each call against the rights the person gave to this app (`connections.mjs`) and to this project. What an app writes is marked as unreviewed and carries its name. A repeated call with the same `request_id` returns the first result and changes nothing.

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
