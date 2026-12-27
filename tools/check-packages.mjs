// Check the actual archives, including the app inside NSIS (the installer stub itself is 32 bit).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { extractFile, getRawHeader, listPackage } from "@electron/asar";
import plist from "plist";
import { hashOf } from "../src/server/updates.mjs";
import { VERSION, RELEASES, RELAY } from "../src/server/version.mjs";
import { ARCHITECTURES, KINDS, PLATFORMS } from "../src/shared/release.mjs";

const root = path.resolve(import.meta.dirname, "..");
const single = process.argv[2] === "--single" ? path.resolve(process.argv[3] ?? "") : null;
const folder = single ? path.dirname(single) : path.resolve(process.argv[2] ?? path.join(root, "dist"));
const packages = [], macHashes = new Map(), sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const seven = (...args) => execFileSync("7z", args, { encoding: "utf8" });
const paths = (file) => seven("l", "-ba", "-slt", file).split("\n").filter((line) => line.startsWith("Path = ")).map((line) => line.slice(7));

// Only write the named member, with a filename we control. Avoid following links in an image.
function member(file, name, to) {
  const fd = fs.openSync(to, "wx");
  try { execFileSync("7z", ["x", "-so", "-spd", file, name], { stdio: ["ignore", fd, "inherit"] }); }
  finally { fs.closeSync(fd); }
  assert.ok(fs.statSync(to).size > 0, name);
  return to;
}

function binary(file, platform, arch) {
  const type = execFileSync("file", ["-b", file], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
  assert.match(type, { linux: /^ELF 64-bit/, win32: /^PE32\+/, darwin: /^Mach-O 64-bit/ }[platform], file);
  assert.match(type, arch === "x64" ? /x86[-_]64/ : /arm64|aarch64/i, file);
}

// 7-Zip only tests the SquashFS data. Electron-builder appends the block
// map and its length, which 7-Zip reports as data after the archive.
function appImage(file) {
  const fd = fs.openSync(file, "r"), size = fs.fstatSync(fd).size;
  const read = (offset, length) => {
    const data = Buffer.alloc(length);
    assert.equal(fs.readSync(fd, data, 0, length, offset), length);
    return data;
  };
  try {
    assert.deepEqual(read(8, 3), Buffer.from([0x41, 0x49, 2]));
    const length = read(size - 4, 4).readUInt32BE();
    assert.ok(length > 0 && length < Math.min(size - 4, 16 * 1024 ** 2));
    const end = size - 4 - length;
    const map = JSON.parse(inflateRawSync(read(end, length), { maxOutputLength: 32 * 1024 ** 2 }));
    assert.equal(map.files.length, 1);
    const [{ sizes, checksums }] = map.files;
    assert.equal(sizes.length, checksums.length);
    assert.equal(sizes.reduce((a, b) => a + b, 0), end);
  } finally { fs.closeSync(fd); }
}

// Every shipped source must belong to this checkout. Matching version
// numbers and entry points alone also match an older, unfixed build.
function checkSources(asar) {
  const expected = new Map();
  for (const dir of ["src", "bin", "skills"]) {
    for (const entry of fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name), name = path.relative(root, file).split(path.sep).join("/");
      if (!/^(?:src\/(?:site|relay)\/|bin\/astwerk-relay\.mjs$)|\.map$/.test(name))
        expected.set(name, sha(fs.readFileSync(file)));
    }
  }
  for (const name of ["LICENSE", "THIRD-PARTY-LICENSES.txt"]) if (fs.existsSync(path.join(root, name))) expected.set(name, sha(fs.readFileSync(path.join(root, name))));
  function walk(files, prefix = "") {
    for (const [basename, item] of Object.entries(files)) {
      const name = prefix + basename;
      if (name === "node_modules" || name === "package.json") continue;
      if (item.files) walk(item.files, name + "/");
      else {
        assert.ok(expected.has(name) && !item.link && !item.unpacked, name);
        assert.equal(sha(extractFile(asar, name)), expected.get(name), name);
        expected.delete(name);
      }
    }
  }
  walk(getRawHeader(asar).header.files);
  assert.deepEqual([...expected.keys()], [], "Fehlende Dateien im Paket");
}

// Whoever passes on a package passes on the work of others: their licences have to be in it, and nothing nobody uses.
function checkLicenses(asar, list, files, folder) {
  const texts = extractFile(asar, "THIRD-PARTY-LICENSES.txt").toString();
  for (const [, name] of list.map((file) => /\/node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(file)).filter(Boolean)) assert.ok(texts.includes(`\n${name} `), `${name} ohne Lizenztext`);
  for (const name of ["LICENSE.electron.txt", "LICENSES.chromium.html"]) assert.ok(files.includes(folder + name), name);
  assert.deepEqual(files.filter((name) => /^usr\/lib\/|elevate\.exe$/.test(name)).concat(list.filter((name) => /pdfjs-dist\/(legacy\/)?web\//.test(name))), []);
}

async function check(file, platform, arch, kind, temp) {
  const local = (name) => path.join(temp, name);
  seven("t", file);
  if (platform === "win32") {
    const inner = "$PLUGINSDIR/app-" + (arch === "x64" ? "64" : "arm64") + ".7z";
    assert.ok(paths(file).includes("$R0/Uninstall Astwerk.exe"));
    file = member(file, inner, local("app.7z"));
    seven("t", file);
  }
  if (platform === "linux") {
    binary(file, platform, arch);
    appImage(file);
    fs.accessSync(file, fs.constants.X_OK);
  }
  const mac = platform === "darwin", contents = (kind === "dmg" ? "Astwerk/" : "") + "Astwerk.app/Contents/";
  const resources = mac ? contents + "Resources/" : "resources/";
  const main = member(file, mac ? contents + "MacOS/Astwerk" : platform === "linux" ? "astwerk" : "Astwerk.exe", local("program"));
  binary(main, platform, arch);
  const asar = member(file, resources + "app.asar", local("app.asar")), list = listPackage(asar);
  const metadata = JSON.parse(extractFile(asar, "package.json"));
  assert.equal(metadata.version, VERSION);
  assert.equal(metadata.main, "src/desktop/main.mjs");
  assert.deepEqual(metadata.updates, RELEASES);
  assert.deepEqual(metadata.chatgptRelay, RELAY);
  for (const name of [metadata.main, "bin/astwerk.mjs", "src/web/index.html", "skills/astwerk/SKILL.md"])
    assert.ok(list.includes("/" + name), name);
  checkSources(asar);
  checkLicenses(asar, list, paths(file), mac ? resources : "");
  const native = paths(file).filter((f) => f.endsWith(".node"));
  assert.deepEqual(native.toSorted(), list.filter((f) => f.endsWith(".node")).map((f) => resources + "app.asar.unpacked" + f).sort());
  const suffix = { linux: "-gnu", win32: "-msvc", darwin: "" }[platform];
  const expected = `skia.${platform}-${arch}${suffix}.node`;
  assert.ok(native.some((f) => path.basename(f) === expected), expected);
  for (const name of native) binary(member(file, name, local(path.basename(name))), platform, arch);
  if (mac) {
    const info = plist.parse(seven("x", "-so", file, contents + "Info.plist"));
    assert.equal(info.CFBundleIdentifier, "app.astwerk.desktop");
    assert.equal(info.CFBundleExecutable, "Astwerk");
    assert.equal(info.ElectronAsarIntegrity["Resources/app.asar"].hash, sha(getRawHeader(asar).headerString));
    assert.ok(paths(file).includes(contents + "_CodeSignature/CodeResources"));
    if (kind === "dmg") assert.equal(seven("x", "-so", file, "Astwerk/Applications"), "/Applications");
    const hashes = await Promise.all([main, asar, ...native.map((f) => local(path.basename(f)))].map(hashOf));
    if (macHashes.has(arch)) assert.deepEqual(hashes, macHashes.get(arch), "DMG und ZIP unterscheiden sich");
    macHashes.set(arch, hashes);
  }
}

for (const [kind, { platform }] of Object.entries(KINDS)) for (const arch of ARCHITECTURES) {
  const cpu = platform === "linux" && arch === "x64" ? "x86_64" : arch;
  const name = `Astwerk-${VERSION}-${PLATFORMS[platform]}-${cpu}.${kind}`, file = path.join(folder, name);
  if (single && file !== single) continue;
  const temp = fs.mkdtempSync(path.join(folder, ".check-"));
  try {
    await check(file, platform, arch, kind, temp);
    packages.push(`${await hashOf(file)}  ${name}\n`);
    console.log("OK", name);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
if (single) {
  assert.equal(packages.length, 1, "Kein passendes Paket für diese Version");
  process.stdout.write(packages[0]);
} else {
  const sums = path.join(folder, "SHA256SUMS");
  if (fs.existsSync(sums)) assert.equal(fs.readFileSync(sums, "utf8"), packages.join(""));
  else fs.writeFileSync(sums, packages.join(""), { flag: "wx" });
}
