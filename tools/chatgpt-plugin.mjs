// Produce the portable plugin for the shared HTTPS service. Only the public
// origin and presentation belong here. Device grants never leave the app.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RELAY, VERSION } from "../src/server/version.mjs";
import { zipWrite } from "../src/server/zip.mjs";

export function plugin(origin) {
  if (!origin?.startsWith("https://") || !URL.canParse(origin) || new URL(origin).origin !== origin)
    throw new Error("Öffentliche HTTPS-Adresse ohne Pfad angeben.");
  const url = origin + "/mcp", icon = "./assets/astwerk.png";
  const auth = {
    type: "oauth", authorizationServerBase: origin, resource: url, client: { mode: "dcr" },
    authorizationUrl: origin + "/authorize", tokenUrl: origin + "/token", registrationUrl: origin + "/register",
    baseScopes: ["astwerk:read"], defaultScopes: ["astwerk:write"],
  };
  const display = {
    displayName: "Astwerk", developerName: "Astwerk", category: "Productivity", capabilities: ["Read", "Write"],
    shortDescription: "Search and edit your projects",
    longDescription: "Keep Astwerk open to search your local projects, read notes and add entries where you allow changes. Choose projects and permissions in Astwerk under Your AI.",
    defaultPrompt: ["List the Astwerk projects I have shared."], logo: icon, composerIcon: icon,
  };
  const manifest = {
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: "astwerk", version: VERSION,
    description: display.shortDescription, extensions: { "com.openai": { interface: display } },
  };
  const mcp = {
    $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
    mcpServers: { astwerk: { type: "streamable-http", url, extensions: { "com.openai": { auth } } } },
  };
  return zipWrite([["plugin.json", JSON.stringify(manifest, null, 2)], ["mcp.json", JSON.stringify(mcp, null, 2)],
    [icon.slice(2), readFileSync(new URL("../src/web/icon-512.png", import.meta.url))]]);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , file] = process.argv;
  if (!file?.endsWith(".zip") || process.argv.length !== 3) throw new Error("node tools/chatgpt-plugin.mjs DATEI.zip");
  writeFileSync(file, plugin(process.env.ASTWERK_RELAY_URL ?? RELAY), { flag: "wx" });
}
