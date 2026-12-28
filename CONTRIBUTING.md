# Contributing

## Report a defect

Open an issue and describe what you did, what you expected and what happened. In the app, **Help → Report a problem** collects the version, the system and the latest unexpected errors for you to copy. It contains nothing from your projects. Please do not attach a data folder or an export with private content.

Vulnerabilities do not belong in an issue. [SECURITY.md](SECURITY.md) says where to report them.

## Propose a change

For anything larger than a fix, please open an issue first, so that we can agree on the direction before you spend time on it.

This repository gets one commit per release, written from a development repository. A pull request is therefore not merged here. If we accept your change, we take it over there, it appears with the next release, and the commit names you as co-author. By opening a pull request you agree that your change is published under the [license](LICENSE) of Astwerk.

## Set up and test

You need Node.js 22.23 or later. Run `npm ci` once.

| What | Command |
|---|---|
| Both test suites after installing Chromium | `npm run check` |
| Everything except the interface | `npm test` |
| The interface | `npm run test:ui`, once before that `npx playwright-core install chromium` |
| A single file | `node --test test/board.test.mjs` |
| Texts and translations | `node tools/texts.mjs` |
| Wrong input to every write route | `node tools/fuzz.mjs .` |
| Speed of the start and the API | `npm run bench` |

`npm run test:ui` runs in Firefox or WebKit if `ASTWERK_TEST_BROWSER` is `firefox` or `webkit`.

On **Linux**, the folder for temporary files must not lie in a hidden folder such as `~/.cache`, because Astwerk takes no files from there.

On **Windows**, `TEMP` must lie outside of `AppData`, for the same reason. Many tests clear their folder while a file in it is still open, which needs a helper:

```powershell
$env:TEMP = $env:TMP = (New-Item -ItemType Directory -Force C:\astwerk-test).FullName
node --import ./test/windows.mjs --disable-warning=ExperimentalWarning --test "test/*.test.mjs"
```

On **macOS**, the folder for temporary files lies behind a link, which no import follows:

```sh
TMPDIR="$(cd "$TMPDIR" && pwd -P)" npm test
```

Tests that need another system skip themselves. All tests use temporary folders and stand-ins for the AI apps. They do not touch your projects, your settings or an account.

## Code

- No framework and nothing to compile. A new dependency needs a good reason.
- A fix comes with a test that fails without it.
- Texts of the interface are written in English in the code and translated into German in `src/web/lang/de`. `node tools/texts.mjs` says what is missing.
- Messages of the server are written in German, the language in which connected AI apps read them. Their English versions are in `src/web/lang/server.js`.
- Comments are in English and give the reason, not the steps.
- Codes such as B118, F10 or R09 in the names of tests are the numbers of defects from internal reviews. They only tell the tests apart.

[docs/architecture.md](docs/architecture.md) explains how the parts work together.
