// Fetches the licences of what is compiled into @napi-rs/canvas and writes tools/licenses/canvas.txt. Needs a network,
// and only after a new version of that package: tools/licenses.mjs says so when its bill of materials no longer fits.
//
//   node tools/licenses-canvas.mjs
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { printLicenses } from "../src/server/licenses.mjs";

const root = path.resolve(import.meta.dirname, ".."), scope = path.join(root, "node_modules/@napi-rs"), read = (...parts) => fs.readFileSync(path.join(scope, ...parts), "utf8");
const build = fs.readdirSync(scope).find((name) => fs.existsSync(path.join(scope, name, "sbom.cdx.json")));
const { components } = JSON.parse(read(build, "sbom.cdx.json")), IN = "(in @napi-rs/canvas)", skia = /Skia-chrome%2Fm(\d+)/.exec(read("canvas", "README.md"))[1];

async function get(url, tries = 4) {
  for (;;) {
    const answer = await fetch(url, { headers: { "User-Agent": "license-text-collector" }, signal: AbortSignal.timeout(60_000) }).catch((error) => ({ ok: false, status: error.message }));
    if (answer.ok) return Buffer.from(await answer.arrayBuffer());
    if (!--tries || answer.status === 404) throw new Error(`${url}: ${answer.status}`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}
const tidy = (text) => text.replaceAll("\r\n", "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\s+$/g, "");
/** A file of a repository at Google; `version` is a commit or a branch. */
const fromGit = async (repository, version, file) => tidy(Buffer.from((await get(`${repository}/+/${version}/${file}?format=TEXT`)).toString(), "base64").toString());

// ── Skia and the libraries it brings, at the commit the bill of materials names ──

const FILES = { default: ["LICENSE"], expat: ["COPYING"], freetype: ["LICENSE.TXT", "docs/FTL.TXT"], harfbuzz: ["COPYING"], highway: ["LICENSE", "LICENSE-BSD3"], "libjpeg-turbo": ["LICENSE.md", "README.ijg"], libjxl: ["LICENSE", "PATENTS"], libwebp: ["COPYING", "PATENTS"] };
/** What two of them want to be said wherever they are used. */
const CREDIT = { freetype: "Portions of this software are copyright © The FreeType Project (https://freetype.org). All rights reserved.", "libjpeg-turbo": "This software is based in part on the work of the Independent JPEG Group." };
const property = (component, name) => component.properties?.find((each) => each.name === name)?.value;
const vendored = components.filter((each) => property(each, "cdx:skia:repositoryUrl")).map(async (each) => {
  const source = property(each, "cdx:skia:repositoryUrl").replace(/\.git$/, ""), files = FILES[each.name] ?? FILES.default;
  const texts = await Promise.all(files.map(async (file) => (files.length > 1 ? `${file}:\n\n` : "") + await fromGit(source, each.version, file)));
  return { name: `${each.name} ${each.version.slice(0, 12)} ${IN}`, license: each.licenses[0].license?.id ?? each.licenses[0].expression, source, text: [CREDIT[each.name], ...texts].filter(Boolean).join("\n\n\n") };
});
const engine = fromGit("https://skia.googlesource.com/skia", `refs/heads/chrome/m${skia}`, "LICENSE").then((text) => ({ name: `Skia m${skia} ${IN}`, license: "BSD-3-Clause", source: "https://skia.org", text }));

// ── The libraries in Rust, as published on crates.io ──

/** Their packages lack the text. */
const ELSEWHERE = [[/^napi/, "https://raw.githubusercontent.com/napi-rs/napi-rs/main/LICENSE"], [/^(base64-simd|vsimd)$/, "https://raw.githubusercontent.com/Nugine/simd/main/LICENSE"], [/^selectors$/, "https://www.mozilla.org/media/MPL/2.0/index.txt"]];
function* untar(bytes) {
  for (let at = 0, size; bytes[at]; at += 512 + Math.ceil(size / 512) * 512) {
    const field = (from, length) => bytes.toString("utf8", at + from, at + from + length).split("\0")[0];
    size = parseInt(field(124, 12), 8);
    if (["0", ""].includes(field(156, 1))) yield [field(345, 155) + field(0, 100), bytes.subarray(at + 512, at + 512 + size)];
  }
}
/** Where there is a choice, the Apache licence: its text is needed only once. */
const pick = (expression) => expression.replace(/[()]/g, "").split(" AND ").map((part) => { const offered = part.split(/ OR | ?\/ ?/); return ["Apache-2.0", "MIT"].find((name) => offered.includes(name)) ?? offered[0]; });
const FITS = { "Apache-2.0": /apache/i, MIT: /^(?!.*(apache|unlicense|zlib|bsd))/i, "Unicode-3.0": /unicode|^license$/i };
async function crate({ name, version }) {
  const files = [...untar(gunzipSync(await get(`https://static.crates.io/crates/${name}/${encodeURIComponent(`${name}-${version}`)}.crate`), { maxOutputLength: 1 << 28 }))].map(([file, bytes]) => [file.split("/").slice(1).join("/"), bytes]);
  const { 1: expression } = /^license = "(.+)"$/m.exec(files.find(([file]) => file === "Cargo.toml")[1]), found = files.filter(([file]) => /(^|\/)(licen[cs]e|copying|patents|notice)[^/]*$/i.test(file));
  return Promise.all(pick(expression).map(async (license) => {
    // The one text of the Apache licence stands for all of them, a notice would have to come along.
    if (license === "Apache-2.0") { if (found.some(([file]) => /notice/i.test(file))) throw new Error(`${name} hat eine NOTICE-Datei`); return { name, version, license, text: null }; }
    let texts = found.filter(([file]) => (FITS[license] ?? /./).test(path.basename(file)));
    if (!texts.length) texts = [["LICENSE", await get(ELSEWHERE.find(([which]) => which.test(name))[1])]];
    return { name, version, license, text: texts.map(([file, bytes]) => (texts.length > 1 ? `${file}:\n\n` : "") + tidy(bytes.toString())).join("\n\n\n") };
  }));
}
const waiting = components.filter((each) => /registry/.test(property(each, "cdx:rust:source"))), done = [];
await Promise.all(Array.from({ length: 8 }, async () => { while (waiting.length) done.push(...await crate(waiting.shift())); }));

const apache = tidy((await get("https://www.apache.org/licenses/LICENSE-2.0.txt")).toString()), groups = new Map();
for (const { name, version, license, text } of [{ name: "The Rust standard library", version: "", license: "Apache-2.0", text: null }, ...done.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))]) {
  const key = text ?? apache, group = groups.get(key) ?? { license, names: [] };
  groups.set(key, group);
  group.names.push(`${name} ${version}`.trim());
}
const blocks = [...groups].sort(([, a], [, b]) => b.names.length - a.names.length).map(([text, { license, names }]) => `${names.join("\n")}\n\nLicense: ${license}\n\n${text}`);
const rust = { name: `Rust libraries ${IN}`, license: [...new Set([...groups.values()].map(({ license }) => license))].sort().join(", "), source: "https://crates.io", text: blocks.join(`\n\n${"-".repeat(80)}\n\n`) };

const entries = await Promise.all([engine, ...vendored]);
fs.writeFileSync(path.join(root, "tools/licenses/canvas.txt"), printLicenses([...entries, rust]));
console.log(`${entries.length + 1} entries, ${done.length} Rust libraries`);
