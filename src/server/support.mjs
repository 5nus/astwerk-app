// What helps whoever is asked about a problem. The person sees it under Help
// and passes it on; Astwerk itself sends none of it.
import os from "node:os";
import { PLATFORMS } from "../shared/release.mjs";
import { SUPPORT, VERSION } from "./version.mjs";

function system({ XDG_CURRENT_DESKTOP: desktop, XDG_SESSION_TYPE: session } = process.env) {
  const { platform, arch, versions } = process, release = process.getSystemVersion?.() ?? os.release();
  return [`Astwerk ${VERSION}`, [PLATFORMS[platform] ?? platform, release, arch, ...(platform === "linux" ? [desktop, session] : [])].filter(Boolean).join(" "),
    versions.electron ? `Electron ${versions.electron}` : `Node.js ${versions.node}`];
}
/** `log` holds the defects of the desktop app; elsewhere they are in the terminal. */
export const support = (log) => () => ({ system: system(), problems: log?.list() ?? [], contact: SUPPORT ?? null });
