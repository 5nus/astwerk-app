// Prepares a release for publishing. It writes files only; uploading them is a separate, deliberate step.
//
//   node tools/release.mjs keygen FILE                  Makes a signing key outside the repository and prints its public half
//   node tools/release.mjs build --key NAME=FILE …      Collects dist/ into release/<version>/{r2,pages} and signs the version file
//       [--packages dist] [--out release] [--notes notes.json]   notes: {"de": "…", "en": "…"}
//   node tools/release.mjs check DIR | ADDRESS          Verifies a prepared folder, or what is really published
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { BUNDLED_SKILLS, loadBundledSkill } from "../src/server/skills.mjs";
import { hashOf, signedBytes, verifiedRelease } from "../src/server/updates.mjs";
import { RELEASES, VERSION } from "../src/server/version.mjs";
import { KINDS, PLATFORMS } from "../src/shared/release.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), FEED = "updates/stable.json", ARCH = { x64: "x64", x86_64: "x64", arm64: "arm64", aarch64: "arm64" };
const publicText = (key) => createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64");
const fail = (message) => { console.error(message); process.exit(1); };

function keygen([target]) {
  const file = path.resolve(target ?? fail("Aufruf: release.mjs keygen DATEI"));
  if (!path.relative(ROOT, file).startsWith("..")) fail("Der private Schlüssel gehört nicht in das Repository. Wähle einen anderen Ordner.");
  const { privateKey } = generateKeyPairSync("ed25519");
  fs.writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  console.log(`Privater Schlüssel: ${file} (nur für dich lesbar, sicher aufbewahren)\nIn package.json unter updates.keys eintragen:\n  "NAME": "${publicText(privateKey)}"`);
}

export async function build({ packages, out, keys, notes = {}, version = VERSION, releases = RELEASES, released = new Date().toISOString().slice(0, 10) }) {
  const target = path.join(out, version), store = path.join(target, "r2", version), found = [];
  if (fs.existsSync(target)) throw new Error(`${target} gibt es schon. Ein veröffentlichtes Paket ändert sich nie: neue Versionsnummer wählen oder den Ordner löschen.`);
  for (const name of fs.readdirSync(packages).sort()) {
    const [, given, system, arch, kind] = /^Astwerk-(.+)-(Windows|macOS|Linux)-(x64|x86_64|arm64|aarch64)\.(\w+)$/.exec(name) ?? [];
    if (given !== version || PLATFORMS[KINDS[kind]?.platform] !== system) continue;
    // The version stands in the folder, so the file keeps its name on the person's computer across updates.
    const file = `Astwerk-${system}-${ARCH[arch]}.${kind}`;
    fs.mkdirSync(store, { recursive: true });
    fs.copyFileSync(path.join(packages, name), path.join(store, file));
    found.push({ platform: KINDS[kind].platform, arch: ARCH[arch], kind, url: `${releases.downloads}${version}/${file}`, size: fs.statSync(path.join(store, file)).size, sha256: await hashOf(path.join(store, file)) });
  }
  if (!found.length) throw new Error(`Keine Pakete der Version ${version} in ${packages}.`);
  const skillDigests = Object.fromEntries(BUNDLED_SKILLS.map(name => [name, loadBundledSkill(name).digest]));
  const release = { version, released, notes, packages: found, skillDigests }, signatures = keys.map(([name, key]) => ({ key: name, value: sign(null, signedBytes(release), key).toString("base64") }));
  const text = `${JSON.stringify({ ...release, signatures }, null, 2)}\n`;
  try { verifiedRelease(text, releases.keys); } // what the installed apps will do with it
  catch (error) { fs.rmSync(target, { recursive: true }); throw error; }
  const feed = path.join(target, "pages", FEED);
  fs.mkdirSync(path.dirname(feed), { recursive: true });
  fs.writeFileSync(feed, text);
  return { target, feed, packages: found };
}

/** Reads a prepared folder or the published addresses, with nothing but what an installed app knows. */
export async function check(source, releases = RELEASES) {
  const remote = /^https?:/.test(source), text = remote ? await (await fetch(source, { redirect: "error" })).text() : fs.readFileSync(path.join(source, "pages", FEED), "utf8"), release = verifiedRelease(text, releases.keys);
  for (const { url, size, sha256 } of release.packages) {
    if (!url.startsWith(releases.downloads)) throw new Error(`${url} liegt nicht unter ${releases.downloads}`);
    const hash = createHash("sha256");
    let length = 0;
    for await (const chunk of remote ? (await fetch(url, { redirect: "error" })).body : fs.createReadStream(path.join(source, "r2", url.slice(releases.downloads.length)))) { length += chunk.length; hash.update(chunk); }
    if (length !== size || hash.digest("hex") !== sha256) throw new Error(`${url} entspricht nicht der Versionsdatei.`);
    console.log(`in Ordnung  ${url}  ${(size / 1024 ** 2).toFixed(1)} MiB`);
  }
  return release;
}

if (process.argv[1] === import.meta.filename) {
  const { values, positionals: [command, ...rest] } = parseArgs({ allowPositionals: true, options: { key: { type: "string", multiple: true, default: [] }, packages: { type: "string", default: path.join(ROOT, "dist") }, out: { type: "string", default: path.join(ROOT, "release") }, notes: { type: "string" } } });
  try {
    if (command === "keygen") keygen(rest);
    else if (command === "check" && rest.length === 1) console.log(`Version ${(await check(rest[0])).version} ist vollständig und unterschrieben.`);
    else if (command === "build" && values.key.length) {
      const keys = values.key.map((each) => { const [, name, file] = /^([^=]+)=(.+)$/.exec(each) ?? fail("--key NAME=DATEI"); return [name, createPrivateKey(fs.readFileSync(file))]; });
      const { target } = await build({ ...values, keys, notes: values.notes ? JSON.parse(fs.readFileSync(values.notes, "utf8")) : {} });
      console.log(`Vorbereitet: ${target}\n  r2/     zuerst in den Bucket laden\n  pages/  danach mit der Website veröffentlichen`);
    } else fail("Aufruf: release.mjs keygen DATEI | build --key NAME=DATEI [--notes DATEI] | check ORDNER|ADRESSE");
  } catch (error) { fail(error.message); }
}
