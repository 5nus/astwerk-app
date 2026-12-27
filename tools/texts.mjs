#!/usr/bin/env node
// Checks the texts of the interface against its catalogs.
//
//   node tools/texts.mjs                      missing and unused texts; exit code 1 if there are any
//   node tools/texts.mjs fill AREA --from DIR adds the German texts AREA (a folder of src/web) lacks, as far as
//                                             the catalogs of an earlier interface (DIR/de-*.js) know them
//   node tools/texts.mjs tidy                 drops unused texts, sorts, and keeps each text once
//
// A text is found where it is written: t("…"), tc("context", "…"), tn(n, "one", "many"), rich("…"), msg("…").
// The check also names messages of the server that the interface can show and that lang/server.js has no English for.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WEB = fileURLToPath(new URL("../src/web/", import.meta.url)), SERVER = fileURLToPath(new URL("../src/server/", import.meta.url)), CATALOGS = path.join(WEB, "lang/de");
/** These modules only answer AI apps, and those read German. */
const AI_ONLY = ["calls", "file-input", "mcp", "operation-files", "operations", "task-work"].map((name) => `${name}.mjs`);
const [command = "check", area] = process.argv.slice(2);
const from = process.argv[process.argv.indexOf("--from") + 1];

/** The arguments of a call as source text; `at` is the place behind its opening bracket. */
function argumentsAt(source, at) {
  const args = [""], open = [];
  for (let k = at; k < source.length; k++) {
    const sign = source[k];
    if (open.at(-1) !== "`" && (sign === '"' || sign === "'")) { const [text] = /^(["'])(?:\\.|(?!\1).)*\1/s.exec(source.slice(k)) ?? [sign]; args[args.length - 1] += text; k += text.length - 1; continue; }
    if (sign === "`" && open.at(-1) === "`") open.pop();
    else if (sign === "`") open.push("`");
    else if (open.at(-1) === "`") {
      if (sign === "\\" || source.startsWith("${", k)) {
        if (sign === "$") open.push("}");
        args[args.length - 1] += sign + source[++k];
        continue;
      }
    }
    else if ("([{".includes(sign)) open.push({ "(": ")", "[": "]", "{": "}" }[sign]);
    else if (")]}".includes(sign)) { if (!open.length) return args; open.pop(); }
    else if (sign === "," && !open.length) { args.push(""); continue; }
    args[args.length - 1] += sign;
  }
  return args;
}
const strings = (code = "") => Array.from(code.matchAll(/"((?:\\.|[^"\\])*)"/g), ([literal]) => JSON.parse(literal));
const READ = { t: ([text]) => strings(text), rich: ([text]) => strings(text), msg: ([text]) => strings(text), tn: ([, one, many]) => [...strings(one), ...strings(many)],
  tc: ([context, text]) => strings(text).flatMap((each) => strings(context).map((name) => `${name}|${each}`)) };

/** text → the areas that use it */
function used() {
  const texts = new Map();
  for (const file of fs.globSync("**/*.js", { cwd: WEB, exclude: (name) => name === "lang" })) {
    const source = fs.readFileSync(path.join(WEB, file), "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    const name = file.includes("/") ? file.split("/")[0] : "shell";
    for (const match of source.matchAll(/(?<![\w.$])(t|tc|tn|rich|msg)\(/g)) for (const text of READ[match[1]](argumentsAt(source, match.index + match[0].length))) texts.set(text, (texts.get(text) ?? new Set()).add(name));
  }
  return texts;
}
// Exercise both forms of optional text in a template, without evaluating server code.
function samples(text) {
  const phrase = /^\s*(["`])(.*)\1\s*$/s.exec(text)?.[2];
  if (!phrase) return [];
  const substitute = (s) => s.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "42");
  const optional = /\$\{\w+\s*\?\s*`([^`]*)`\s*:\s*""\}/g;
  return new Set([substitute(phrase.replace(optional, "$1")), substitute(phrase.replace(optional, ""))]);
}
async function withoutEnglish() {
  const { english } = await import("../src/web/lang/server.js"), found = new Set();
  for (const file of fs.globSync(["*.mjs", "../desktop/*.mjs"], { cwd: SERVER }).filter((name) => !AI_ONLY.includes(name))) {
    const source = fs.readFileSync(path.join(SERVER, file), "utf8");
    for (const match of source.matchAll(/\b(UserError|missing|conflict|refuse|rejected|offline|oneOf)\(/g)) {
      const [text, , label] = argumentsAt(source, match.index + match[0].length);
      // values.oneOf supplies the format, the calls supply the actual error label.
      if (file === "values.mjs" && text === '`${what}: ${value}`') continue;
      const messages = match[1] === "oneOf" ? [...samples(label)].map(name => `${name}: 42`) : samples(text);
      for (const message of messages) if (english(message) === message) found.add(`${file}: ${JSON.stringify(message)}`);
    }
  }
  return [...found];
}
const read = async (file) => (fs.existsSync(file) ? { ...(await import(pathToFileURL(file))).default } : {});
const write = (name, texts) => fs.writeFileSync(path.join(CATALOGS, `${name}.js`), `// German texts of the interface: ${name}. Kept in order by tools/texts.mjs.\nexport default {\n${
  Object.keys(texts).sort().map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(texts[key])},\n`).join("")}};\n`);

const texts = used(), catalogs = {};
for (const file of fs.readdirSync(CATALOGS)) catalogs[file.replace(".js", "")] = await read(path.join(CATALOGS, file));
const known = Object.assign({}, ...Object.values(catalogs));

if (command === "fill") {
  const earlier = {};
  for (const file of fs.readdirSync(from).filter((name) => /^de-\w+\.js$/.test(name))) Object.assign(earlier, await read(path.join(from, file)));
  const missing = [...texts].filter(([text, areas]) => areas.has(area) && !Object.hasOwn(known, text)).map(([text]) => text);
  const found = missing.filter((text) => Object.hasOwn(earlier, text) || Object.hasOwn(earlier, text.split("|").at(-1)));
  write(area, { ...catalogs[area], ...Object.fromEntries(found.map((text) => [text, earlier[text] ?? earlier[text.split("|").at(-1)]])) });
  console.log(`${found.length} added, still to write:\n${missing.filter((text) => !found.includes(text)).map((text) => `  ${JSON.stringify(text)}`).join("\n")}`);
} else if (command === "tidy") {
  const seen = new Set();
  for (const [name, catalog] of Object.entries(catalogs)) write(name, Object.fromEntries(Object.entries(catalog).filter(([key]) => texts.has(key) && !seen.has(key) && seen.add(key))));
} else {
  const list = (title, entries) => entries.length && console.log(`${title}: ${entries.length}\n${entries.map((entry) => `  ${entry}`).join("\n")}`);
  // A text that is the same in both languages needs no entry; a context always does.
  const missing = [...texts].filter(([text]) => !Object.hasOwn(known, text)).map(([text, areas]) => `${[...areas]}: ${JSON.stringify(text)}`);
  const unused = Object.entries(catalogs).flatMap(([name, catalog]) => Object.keys(catalog).filter((text) => !texts.has(text)).map((text) => `${name}: ${JSON.stringify(text)}`));
  const different = Object.entries(catalogs).flatMap(([name, catalog]) => Object.entries(catalog).filter(([text, german]) => known[text] !== german).map(([text]) => `${name}: ${JSON.stringify(text)}`));
  const messages = await withoutEnglish();
  list("Missing", missing);
  list("Messages of the server without English", messages);
  list("Unused", unused);
  list("Different in two catalogs", different);
  console.log(`${texts.size} texts`);
  if (missing.length || messages.length || unused.length || different.length) process.exitCode = 1;
}
