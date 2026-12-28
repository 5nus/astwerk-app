import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { init, parse } from "es-module-lexer";

const root = fs.realpathSync(path.resolve(import.meta.dirname, ".."));
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const { dependencies, optionalDependencies, devDependencies } = read("package.json");
const runtime = { ...dependencies, ...optionalDependencies }, all = { ...runtime, ...devDependencies };

test("npm installs the locked registry packages inside this checkout", () => {
  const { packages } = read("package-lock.json");
  for (const [location, entry] of Object.entries(packages)) {
    if (!location) continue;
    assert.ok(location.startsWith("node_modules/") && !entry.link, location);
    assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, location);
    assert.match(entry.integrity, /^sha512-/, location);
    const installed = path.resolve(root, location);
    assert.ok(installed.startsWith(root + path.sep), location);
    if (fs.existsSync(installed)) assert.equal(fs.realpathSync(installed), installed, location);
  }
  for (const [name, version] of Object.entries(all)) {
    const folder = "node_modules/" + name;
    assert.equal(packages[folder]?.version, version, name);
    const local = path.join(root, folder);
    if (Object.hasOwn(optionalDependencies, name) && !fs.existsSync(local)) continue;
    assert.equal(read(folder + "/package.json").version, version, name);
  }
});

// Browser imports are URLs in the site and inside page.evaluate(). Only the
// site provides /site, including the two additional relative imports in the app.
function browserModule(file, specifier, dynamic) {
  const page = /^src\/(?:site|web)\/.*\.js$/.test(file);
  const evaluate = dynamic && /^(?:test\/ui\/|tools\/(?:scenes\/|bench-touch\.mjs$))/.test(file);
  if (!page && !evaluate) return false;
  if (dynamic && (file === "src/web/app.js" && specifier === "./site/visit.js" ||
    file === "src/web/core/api.js" && specifier === "../site/public-data.js" ||
    file === "src/web/board/nodes.js" && specifier === "/site/drawn/map.js")) return true;
  if (!/^\/(?:[\w-]+\/)*[\w-]+\.m?js$/.test(specifier)) return false;
  // Optional URLs understood only by older versions in the comparison browser.
  if (file.startsWith("tools/scenes/") && /^\/(?:model|tree|areas|ui|sources)\.js$/.test(specifier)) return true;
  const base = /^\/(?:site|shared)\//.test(specifier) ? "src" : "src/web";
  const local = path.join(root, base, specifier);
  return fs.existsSync(local) && fs.realpathSync(local) === local;
}

test("the app and its tools declare their own imports and stay in this checkout", async () => {
  await init;
  for (const dir of ["bin", "src", "test", "tools"]) {
    assert.equal(fs.realpathSync(path.join(root, dir)), path.join(root, dir));
    for (const file of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      const source = path.join(root, dir, file);
      assert.equal(fs.realpathSync(source), source);
      if (!/\.[cm]?js$/.test(file)) continue;
      const [imports] = parse(fs.readFileSync(source, "utf8"), source);
      for (const { n: specifier, d } of imports) {
        if (!specifier || specifier.startsWith("node:")) continue;
        const message = `${dir}/${file} imports ${specifier}`;
        if (browserModule(dir + "/" + file.split(path.sep).join("/"), specifier, d >= 0)) continue;
        if (specifier.startsWith(".")) {
          const local = path.resolve(path.dirname(source), specifier);
          assert.ok(local.startsWith(root + path.sep), message);
          assert.ok(fs.realpathSync(local).startsWith(root + path.sep), message);
          continue;
        }
        const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
        const allowed = dir === "test" || dir === "tools" || (dir === "src" && name === "electron") ? all : runtime;
        assert.ok(Object.hasOwn(allowed, name), message + " without a direct dependency");
      }
    }
  }
});
