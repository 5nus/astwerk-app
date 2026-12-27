// Writes THIRD-PARTY-LICENSES.txt: everything in the packages of Astwerk that somebody else wrote, with its version, licence
// and full text. The app shows it under "About Astwerk".
//
//   node tools/licenses.mjs            writes it, after every change of package-lock.json
//   node tools/licenses.mjs --check    only says whether it is up to date; exit code 1 if it is not
//
// package-lock.json names the packages, node_modules and src/web/fonts have their texts. tools/licenses/ holds the others:
// canvas.txt   what is compiled into @napi-rs/canvas (written by licenses-canvas.mjs)
// bundled.txt  code of other packages inside the published files of a package
// around.txt   icons, and what the finished packages for Linux and Windows add
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseLicenses, printLicenses } from "../src/server/licenses.mjs";

const root = path.resolve(import.meta.dirname, ".."), FILE = "THIRD-PARTY-LICENSES.txt";
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8").replaceAll("\r\n", "\n");
const refuse = (condition, message) => { if (condition) throw new Error(message); };

const INTRO = `Third-party licenses

Astwerk contains the software and the fonts below. Every entry names the version, the license, where it comes from and
the full text. The licenses of Chromium, Node.js and FFmpeg are in LICENSES.chromium.html, which Electron adds.

Written by tools/licenses.mjs. Do not edit.
`;
/**
 * With these, Astwerk can be passed on under AGPL-3.0, as long as the texts come along. MPL-2.0 and LGPL-2.1 also ask for the
 * source of their own files, which every entry names. GPL-2.0 without a later version would not go together with it.
 */
const ALLOWED = new Set(["Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "FTL", "ICU", "IJG", "ISC", "LGPL-2.1", "libpng-2.0", "MIT", "MPL-2.0", "OFL-1.1", "Unicode-3.0", "Zlib"]);
/** The files of each typeface start with its key. */
const FONTS = { "hanken-grotesk": ["Hanken Grotesk", "OFL.txt"], "klee-one": ["Klee One", "OFL-klee-one.txt"], caveat: ["Caveat", "OFL-caveat.txt"] };

/** What npm puts into the packages, for all systems. */
export const shipped = () => Object.entries(JSON.parse(read("package-lock.json")).packages).filter(([at, { dev }]) => at && !dev)
  .map(([at, { version, license, os }]) => ({ at, version, license, name: at.split("node_modules/").at(-1), system: !!os }));

/** The files of a package that reach a computer, see packaging.json. */
function files(at) {
  const left = JSON.parse(read("src/desktop/packaging.json")).files.filter((each) => each.startsWith("!node_modules/")).map((each) => each.slice(1));
  return fs.readdirSync(path.join(root, at), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.slice(at.length).includes("/node_modules/") && !left.some((pattern) => path.matchesGlob(file, pattern))).sort();
}
function texts(at) {
  const found = files(at).filter((file) => /^(licen[cs]e|copying|notice)/i.test(path.basename(file)));
  refuse(!found.length, `${at} enthält keinen Lizenztext`);
  return found.map((file) => (found.length > 1 ? `${file.slice(at.length + 1)}:\n\n` : "") + read(file).replace(/^\n+|\s+$/g, "")).join("\n\n\n");
}
/** Bundlers say in a comment from which package the next lines come. */
const ORIGIN = /^;?\/\/.*?node_modules\/(?:\.pnpm\/((?:@[\w.-]+\+)?[\w.-]+)@([\w.-]+?)(?:_[^/]*)?|((?:@[\w.-]+\/)?[\w.-]+))\//gm;
const bundled = (at) => new Set(files(at).filter((file) => /\.[cm]?js$/.test(file)).flatMap((file) => [...read(file).matchAll(ORIGIN)].map(([, name, version, plain]) => (plain ? `${plain} ` : `${name.replace("+", "/")} ${version}`))));

export function build() {
  const all = shipped(), stored = ["around", "bundled", "canvas"].flatMap((name) => parseLicenses(read("tools/licenses", `${name}.txt`)));
  const entries = all.filter(({ system }) => !system).map(({ at, name, version, license }) => {
    const { version: installed, optionalDependencies: own = {} } = JSON.parse(read(at, "package.json"));
    refuse(installed !== version, `${name} ist als ${installed} installiert, package-lock.json nennt ${version}: npm ci`);
    // The same program for each system: one of them is installed here, and the text of the package counts for all.
    const systems = all.filter((each) => each.system && own[each.name] === each.version && each.license === license);
    return { name: `${name} ${version}`, license, source: `https://www.npmjs.com/package/${name}`, text: (systems.length ? `This license also covers its program for each system:\n${systems.map((each) => `${each.name} ${each.version}`).join("\n")}\n\n\n` : "") + texts(at) };
  });
  for (const { name, version } of all.filter(({ system }) => system)) refuse(!entries.some(({ text }) => text.includes(`\n${name} ${version}\n`)), `${name} gehört zu keinem Paket oder steht unter einer anderen Lizenz`);

  const { version, license } = JSON.parse(read("node_modules/electron/package.json"));
  entries.push({ name: `electron ${version}`, license, source: "https://www.electronjs.org", text: texts("node_modules/electron") });
  for (const file of fs.readdirSync(path.join(root, "src/web/fonts"))) refuse(file.endsWith(".woff2") && !Object.keys(FONTS).some((key) => file.startsWith(key)), `Zu welcher Schrift gehört ${file}?`);
  for (const [name, file] of Object.values(FONTS)) { const text = read("src/web/fonts", file).trimEnd(); entries.push({ name, license: "OFL-1.1", source: /\((https:[^)]+)\)/.exec(text)[1], text }); }
  entries.push(...stored);

  // What lies inside of others has to be among them.
  const has = (name) => entries.some((entry) => entry.name === name);
  for (const { at, name: host } of all.filter(({ system }) => !system)) for (const part of bundled(at)) {
    refuse(!has(part) && !entries.some(({ name }) => name.startsWith(part) && name.endsWith(` (in ${host})`)), `${host} enthält ${part.trim()}: Text in tools/licenses/bundled.txt ergänzen`);
  }
  const rust = stored.find(({ name }) => name.startsWith("Rust libraries")).text.split("\n");
  for (const file of fs.globSync("node_modules/@napi-rs/*/sbom.cdx.json", { cwd: root })) for (const { name, version = "", properties = [] } of JSON.parse(read(file)).components) {
    if (properties.some(({ value }) => /crates\.io/.test(value))) refuse(!rust.includes(`${name} ${version}`), `@napi-rs/canvas enthält ${name} ${version}: node tools/licenses-canvas.mjs`);
    else if (properties.some((each) => each.name === "cdx:skia:repositoryUrl")) refuse(!has(`${name} ${version.slice(0, 12)} (in @napi-rs/canvas)`), `@napi-rs/canvas enthält eine andere Fassung von ${name}: node tools/licenses-canvas.mjs`);
  }
  for (const { name, license } of entries) for (const each of license.split(/, | AND /)) refuse(!ALLOWED.has(each), `${name} steht unter ${each}. Passt das zur Weitergabe von Astwerk?`);

  const key = ({ name }) => name.replace("@", "").toLowerCase();
  const file = `${INTRO}\n${printLicenses(entries.sort((a, b) => (key(a) < key(b) ? -1 : 1)))}`;
  refuse(JSON.stringify(parseLicenses(file)) !== JSON.stringify(entries), "Ein Text sieht aus wie der Kopf eines Eintrags.");
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const next = build(), target = path.join(root, FILE);
  if (!process.argv.includes("--check")) fs.writeFileSync(target, next);
  else if (!fs.existsSync(target) || read(FILE) !== next) { console.error(`${FILE} ist nicht aktuell: node tools/licenses.mjs`); process.exitCode = 1; }
  console.log(`${parseLicenses(next).length} entries`);
}
