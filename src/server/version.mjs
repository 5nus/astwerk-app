// The one version number, the name of the licence, where newer versions are published and where a person
// can ask for help (an email address or a page, null until there is one); all from package.json.
import { readFileSync } from "node:fs";

export const { version: VERSION, license: LICENSE, updates: RELEASES, chatgptRelay: RELAY, support: SUPPORT } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
