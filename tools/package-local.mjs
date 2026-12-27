// Builds the packages of a beta for all systems on one Linux computer. No upload, no publishing credentials, no signing identity:
// Windows and macOS therefore warn when somebody opens them. Certificates need the builders of those systems (npm run package).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getAppImageTools } from "app-builder-lib/out/toolsets/linux.js";
import { ARCHITECTURES } from "../src/shared/release.mjs";
import { hashOf } from "../src/server/updates.mjs";
import { VERSION, RELEASES } from "../src/server/version.mjs";

const root = path.resolve(import.meta.dirname, ".."), at = (...parts) => path.join(root, ...parts);
const output = path.resolve(process.argv[2] ?? at("dist"));
assert.equal(process.platform, "linux");
assert.ok(VERSION.includes("-"), "Nur für Vorabversionen wie 0.4.0-beta.1");
const updates = !!Object.keys(RELEASES.keys).length;
assert.ok(!updates || RELEASES.manual?.includes("darwin"), "Ohne Signatur von Apple kann sich die Mac-App nicht selbst ersetzen. In package.json gehört „darwin“ zu updates.manual.");
assert.ok(!fs.existsSync(output) || fs.readdirSync(output).length === 0, "Leeren Zielordner wählen");
fs.mkdirSync(at(".review"), { recursive: true });
const work = fs.mkdtempSync(at(".review", "desktop-"));
const run = (cwd, command, ...args) => execFileSync(command, args, {
  cwd, stdio: command === "dmg" ? ["ignore", "ignore", "inherit"] : "inherit"
});
const copy = (from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
const read = (file) => JSON.parse(fs.readFileSync(at(file), "utf8"));
const { version: electronVersion } = read("node_modules/electron/package.json");
const electronDownload = { checksums: read("node_modules/electron/checksums.json") };
const config = read("src/desktop/packaging.json"), bundleVersion = VERSION.split("-")[0];
process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
delete process.env.ELECTRON_RUN_AS_NODE;

// Recreate links explicitly. Following a framework symlink or losing its executable
// permissions during the HFS copy produces a mountable image with a broken app.
async function macImage(folder, arch, dest) {
  const name = "Astwerk.app", app = path.join(folder, name), base = path.join(dest, `Astwerk-${VERSION}-macOS-${arch}`);
  const entitlements = at("node_modules/app-builder-lib/templates/entitlements.mac.plist");
  const sign = ["--code-signature-flags", "runtime", "-e", entitlements];
  for (const helper of fs.readdirSync(path.join(app, "Contents/Frameworks")).filter((file) => file.endsWith(".app"))) {
    const scope = `Contents/Frameworks/${helper}:`;
    sign.push("--code-signature-flags", scope + "runtime", "-e", scope + entitlements);
  }
  run(folder, "rcodesign", "sign", "-C", "/dev/null", ...sign, name);
  run(folder, "zip", "-qry", "-y", base + ".zip", name);
  const image = "volume.hfs", files = [name], links = [];
  for (const dir of files) {
    if (!fs.lstatSync(path.join(folder, dir)).isDirectory()) continue;
    for (const entry of fs.readdirSync(path.join(folder, dir), { withFileTypes: true })) {
      (entry.isSymbolicLink() ? links : files).push(path.join(dir, entry.name));
    }
  }
  const size = files.reduce((total, f) => total + fs.lstatSync(path.join(folder, f)).size, 0);
  run(folder, "truncate", "-s", String(Math.ceil(size / 1048576) + 128) + "M", image);
  // Not case-sensitive (-s): there macOS counts the folders in a folder, `hfsplus` does not, and the image opens only after a warning.
  run(folder, "mkfs.hfsplus", "-v", "Astwerk", image);
  const hfs = (...args) => run(folder, "hfsplus", image, ...args);
  for (const file of files) {
    const entry = fs.lstatSync(path.join(folder, file)), target = "/" + file;
    if (entry.isDirectory()) hfs("mkdir", target);
    else {
      hfs("add", file, target);
      if (entry.mode & 0o111) hfs("chmod", "755", target);
    }
  }
  for (const link of links) hfs("symlink", "/" + link, fs.readlinkSync(path.join(folder, link)));
  hfs("symlink", "/Applications", "/Applications");
  run(folder, "fsck.hfsplus", "-fn", image);
  run(folder, "dmg", "build", image, base + ".dmg");
  run(folder, "dmg", "extract", base + ".dmg", "readback.hfs");
  run(folder, "fsck.hfsplus", "-fn", "readback.hfs");
  assert.equal(await hashOf(path.join(folder, image)), await hashOf(path.join(folder, "readback.hfs")));
}

// electron-builder would add old libraries for notifications and tray icons to every AppImage. Astwerk has neither, and
// libindicator is under the GPL. With empty folders in their place the package has none of them.
async function bareAppImage() {
  const tools = path.dirname((await getAppImageTools(config.toolsets.appimage)).mksquashfs), bare = path.join(work, "appimage-tools");
  for (const arch of ARCHITECTURES) fs.mkdirSync(path.join(bare, "lib", arch), { recursive: true });
  for (const name of fs.readdirSync(tools)) if (name !== "lib") fs.symlinkSync(path.join(tools, name), path.join(bare, name));
  process.env.APPIMAGE_TOOLS_PATH = bare;
}

async function build(platform, arch, target) {
  const dir = path.join(work, `${platform}-${arch}`), dest = path.join(dir, "out");
  fs.mkdirSync(dir);
  for (const file of ["package.json", "package-lock.json", "bin", "src", "skills", "THIRD-PARTY-LICENSES.txt", "LICENSE"].filter((name) => fs.existsSync(at(name)))) fs.cpSync(at(file), path.join(dir, file), { recursive: true });
  run(dir, "npm", "ci", "--omit=dev", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline", "--os=" + platform, "--cpu=" + arch);
  const options = { ...config, electronVersion, electronDownload, directories: { ...config.directories, output: dest },
    win: { ...config.win, signExecutable: false }, mac: { ...config.mac, bundleVersion, bundleShortVersion: bundleVersion, identity: null } };
  fs.writeFileSync(path.join(dir, "local.json"), JSON.stringify(options));
  run(dir, process.execPath, at("node_modules/electron-builder/cli.js"), "--config", "local.json", ...target, "--" + arch, "--publish", "never");
  if (platform === "darwin") await macImage(path.join(dest, arch === "x64" ? "mac" : "mac-arm64"), arch, dest);
  for (const file of fs.readdirSync(dest).filter((f) => /\.(AppImage|dmg|zip|exe)$/.test(f))) copy(path.join(dest, file), path.join(work, file));
}

try {
  await bareAppImage();
  for (const arch of ARCHITECTURES) {
    await build("linux", arch, ["--linux", "AppImage"]);
    await build("win32", arch, ["--win", "nsis"]);
    await build("darwin", arch, ["--mac", "dir"]);
  }
  run(root, process.execPath, at("tools/check-packages.mjs"), work);
  fs.mkdirSync(output, { recursive: true });
  for (const file of fs.readdirSync(work).filter((f) => f.startsWith("Astwerk-") || f === "SHA256SUMS")) copy(path.join(work, file), path.join(output, file));
  console.log(output);
  if (!updates) console.warn("Ohne Updateschlüssel in package.json fragt diese Fassung nie nach neuen Versionen. Vor dem Verteilen einen anlegen: node tools/release.mjs keygen DATEI.");
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
