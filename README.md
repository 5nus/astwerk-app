# Astwerk

Astwerk is a desktop app for projects made of notes, documents, sources, findings, questions, decisions and tasks. A project is a mind map: topics branch out from its middle, entries belong to the topics and can refer to each other. AI apps on the same computer can read a project and add to it once you allow them to.

Everything is stored in a folder on your computer. There is no account and no server. The interface is available in English and German. Astwerk is in beta.

![A project in Astwerk: a mind map with five topics around the name of the project](docs/astwerk.webp)

## Download

<https://astwerk.app/download> has packages for Windows, macOS and Linux, each for x64 and ARM64.

The packages carry no certificate from Microsoft or Apple. Windows and macOS therefore warn when you open one, and the download page explains how to go on. On Windows and Linux Astwerk updates itself, on macOS it only tells you about a new version. You can change that under **Settings → Updates**. On Linux it adds itself to the menu of your desktop when you first open it.

## Run it from source

You need [Node.js](https://nodejs.org/) 22.23 or later.

```sh
git clone https://github.com/5nus/astwerk-app.git astwerk
cd astwerk
npm ci
npm start -- --demo
```

Then open <http://127.0.0.1:4317>. With `--demo`, Astwerk starts with an example project and keeps its data in `.demo-data` inside the checkout. Without it, it opens the same data folder as the installed app. `--data FOLDER` chooses another folder, `--port NUMBER` another port. Messages in the terminal are in German.

In a window of its own, like the installed app:

```sh
npm run desktop -- --data .dev-data
```

## Test it

```sh
npm test                                # storage, API, files, AI access, updates
npx playwright-core install chromium    # once, for the next command
npm run test:ui                         # the interface in Chromium
```

[CONTRIBUTING.md](CONTRIBUTING.md) lists what is different on Windows and macOS.

## Build packages

`npm run package` builds the packages for the system it runs on and puts them into `dist/`. [docs/architecture.md](docs/architecture.md#packages-and-releases) describes how to build all of them on Linux and what to watch for before you pass one on.

A package looks for updates at the addresses in `package.json` and accepts them with the keys listed there. Before you pass on packages of your own, enter your own addresses and keys under `updates`, or empty `updates.keys` to switch updates off. Otherwise your version replaces itself with ours.

## Your data

| System | Folder |
|---|---|
| Windows | `%USERPROFILE%\Astwerk Desktop` |
| macOS | `~/Library/Application Support/Astwerk Desktop` |
| Linux | `~/.local/share/astwerk-desktop` |

The folder holds an SQLite database, the attached files and daily backups. It is not encrypted. You can export a project as a folder of Markdown files, which any editor or Obsidian opens, or as JSON.

Astwerk uses the network for this:

- About once a day it looks for a new version. The request says nothing about you or your projects.
- For a web page you add as a source, it fetches title, description and picture. For a DOI, it asks doi.org for the details.
- The project assistant sends excerpts of the projects you choose to the model you choose. It is off until you switch it on. In **To-do list → Organize inbox**, preview where tasks belong. You can separately allow automatic filing for each project. While the app runs, it then files new tasks and checks new uploads for missing tasks. It can create topics, folders and tasks linked to their source. You can revoke this permission in the same dialog.

What a connected AI app reads goes to the provider of that app.

## Find links and tasks

On the dashboard, **Links** lists web addresses from sources and entry text, including entries inside closed folders. Choose a main topic to narrow the list. Select the title to read the entry or the address to open the website.

The to-do inbox groups tasks by topic and subtopic on both the dashboard and the board. A task in two topics can be checked off in either one. Filing it in a to-do folder of your own takes it out of the inbox and keeps its topics.

## Connect your AI

**Your AI** in the sidebar sets up Claude Desktop, ChatGPT Desktop, Claude Code, Codex, Gemini CLI, Cursor, VS Code, Devin Desktop (formerly Windsurf) and LM Studio. Other apps that speak the [Model Context Protocol](https://modelcontextprotocol.io/) can be set up by hand. The app starts Astwerk as a program on your computer and talks to it directly.

A new connection may only read, and it sees no project until you choose some. You can change its rights or withdraw them at any time.

Use ChatGPT Desktop in a local chat on this computer. If you also connected Codex, ChatGPT uses its permissions. **Your AI** shows which projects are available. On Linux, if ChatGPT still has an older copy of the plugin after an update, choose **Refresh plugin** in Astwerk or open **Plugins → Personal** in ChatGPT Desktop. Then start a new local chat.

ChatGPT and Claude in the browser cannot reach your projects. Astwerk helps you copy texts into such a chat and save the reply. `src/relay` contains a service that could connect ChatGPT in the browser. There is no public instance of it, and the app is not set up to use one.

## Code

| Folder | Content |
|---|---|
| `src/server` | storage, API, access for AI apps, import, export, backups, updates |
| `src/web` | the interface in plain JavaScript, HTML and CSS |
| `src/shared` | rules that server and interface share |
| `src/desktop` | the desktop app around them, built on Electron |
| `src/relay` | the service for ChatGPT in the browser, not in use |
| `bin` | the command line |
| `skills` | what Astwerk tells AI apps about working with a project |
| `test`, `tools` | tests, packages and releases |

There is no framework, and nothing has to be compiled. [docs/architecture.md](docs/architecture.md) explains how the parts work together.

## License

Copyright (C) 2026 Astwerk

Astwerk is free software under the GNU Affero General Public License, version 3: [AGPL-3.0-only](LICENSE). You may use it for any purpose, change it, pass it on and sell it. Whoever passes on Astwerk or a changed version, or lets others use a changed version over a network, has to give them its source code under the same license. It comes without any warranty.

The license is about the code. It gives no right to the name Astwerk and its logo, so give a changed version its own.

[THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt) lists the software and fonts by others in the packages, with their licenses. The app leads to both under **Settings → About Astwerk**.
