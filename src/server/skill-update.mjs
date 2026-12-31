// Running AppImages and Electron processes can keep the old, immutable asar
// mounted after an upgrade. Only the installed board writes this handover.
// A file in the data directory alone can never authorize new instructions.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { compareVersions } from "../shared/release.mjs";
import { connectionFolder, readSkillUpdate, writeConnectionFile } from "./connections.mjs";
import { BUNDLED_SKILLS, bundledMarkdown, loadBundledSkill, loadCatalog, skillCatalog } from "./skills.mjs";
import { verifiedRelease } from "./updates.mjs";
import { RELEASES, VERSION } from "./version.mjs";

export function publishSkills(db, manifest, digests) {
  const files = {};
  for (const name of BUNDLED_SKILLS) {
    const skill = loadBundledSkill(name);
    if (skill.digest !== digests[name] || skill.files.size !== 1) return;
    files[name] = skill.files.get(skill.uri).bytes.toString("base64");
  }
  const bytes = Buffer.from(JSON.stringify({ manifest, files }));
  if (bytes.length <= 4_194_304) writeConnectionFile(db, "skills.bundle", bytes);
}

/** Keep the last complete signed set across missing, replaced or unreadable
 * files. Code, tool selection and permission checks always remain local. */
export function packageCatalog(db, { version = VERSION, keys = RELEASES.keys } = {}) {
  let stamp, latest = version, installed, bundled;
  return (options = {}) => {
    try {
      const file = path.join(connectionFolder(db), "skills.bundle");
      const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      const now = stat && [stat.dev, stat.ino, stat.ctimeNs, stat.size].join(":");
      if (now && now !== stamp) {
        const { manifest, files } = JSON.parse(readSkillUpdate(db).toString("utf8"));
        stamp = now;
        const release = verifiedRelease(manifest, keys);
        if (compareVersions(release.version, latest) > 0) {
          const read = name => {
            const bytes = Buffer.from(files[name], "base64");
            const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
            if (digest !== release.skillDigests?.[name]) throw new Error("Ungültige Skillfassung");
            return bundledMarkdown(name, bytes);
          };
          installed = loadCatalog({ bundled: read });
          bundled = read;
          latest = release.version;
        }
      }
    } catch { /* A missing or damaged handover must not interrupt a tool call. */ }
    if (installed && options.refreshExternal && process.env.ASTWERK_SKILLS_DIR) installed = loadCatalog({ bundled });
    return installed ?? skillCatalog(options);
  };
}
