// The licences people can read under "About Astwerk": its own, those of everything it brings along, and the ones Electron
// adds for Chromium and Node.js. All of them lie in the package, so they open without a network.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Answer } from "./routes.mjs";
import { LICENSE, VERSION } from "./version.mjs";

const RULE = "=".repeat(80), ENTRY = /^={80}\n(.+)\n(.+)\n(.+)\n={80}\n/m;
/** THIRD-PARTY-LICENSES.txt is written by tools/licenses.mjs, LICENSE by hand. */
const read = (name) => {
  const file = fileURLToPath(new URL(`../../${name}`, import.meta.url));
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n") : null;
};

/** The entries of such a file: { name, license, source, text }. What stands before the first one is for whoever opens the file. */
export function parseLicenses(file) {
  const [, ...parts] = file.split(ENTRY);
  return Array.from({ length: parts.length / 4 }, (_, k) => {
    const [name, license, source, text] = parts.slice(4 * k, 4 * k + 4);
    return { name, license, source, text: text.replace(/^\n+|\s+$/g, "") };
  });
}
export const printLicenses = (entries) => entries.map(({ name, license, source, text }) => `${[RULE, name, license, source, RULE].join("\n")}\n\n${text}\n`).join("\n");

/** Electron lays this page next to the program, on a Mac into the resources of the app. Without Electron there is no Chromium. */
const shippedCredits = () => (process.versions.electron ? [process.resourcesPath, path.dirname(process.execPath)] : []).map((dir) => path.join(dir, "LICENSES.chromium.html")).find((file) => fs.existsSync(file));
// Its own stylesheet only exists inside Chrome.
const STYLE = `<style>body { max-width: 84ch; margin: 0 auto; padding: 24px 16px; font: 14px/1.5 system-ui, sans-serif; } .page-title { font-size: 22px; } .title { font-weight: 600; } .product { margin-top: 28px; }
  label, [hidden] { display: none; } pre { font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }</style></head>`;

/** `credits`: where that page is, for tests. */
export function licenseRoutes(on, _, { credits = shippedCredits() } = {}) {
  on("GET", "/licenses", () => { const text = read("LICENSE"); return { version: VERSION, license: text && { name: LICENSE ?? "", text: text.trimEnd() }, credits: !!credits }; });
  on("GET", "/licenses/software", () => ({ software: parseLicenses(read("THIRD-PARTY-LICENSES.txt") ?? "") }));
  if (credits) on("GET", "/licenses/credits", () => new Answer(fs.readFileSync(credits, "utf8").replace("</head>", STYLE), "text/html; charset=utf-8"));
}
