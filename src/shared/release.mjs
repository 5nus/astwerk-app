// The version file of Astwerk: a small static JSON file that names the newest
// version and its packages. The app checks it for updates, the website takes
// its download links from it. Whether it is genuine, only the app can tell
// (src/server/updates.mjs).

/** What each kind of package is for. The name of a kind is its file extension. */
export const KINDS = {
  AppImage: { platform: "linux", installs: true, updates: true },
  exe: { platform: "win32", installs: true, updates: true },
  dmg: { platform: "darwin", installs: true, updates: false },
  zip: { platform: "darwin", installs: false, updates: true },
};
export const PLATFORMS = { win32: "Windows", darwin: "macOS", linux: "Linux" };
export const ARCHITECTURES = ["x64", "arm64"];

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const isVersion = (value) => typeof value === "string" && value.length <= 60 && VERSION.test(value);

/** Below zero if `a` is older than `b`, in the order of Semantic Versioning: 1.2.0-beta.2 < 1.2.0-beta.10 < 1.2.0. */
export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => { const [, major, minor, patch, pre] = VERSION.exec(version); return { numbers: [major, minor, patch].map(Number), pre: pre?.split(".") ?? [] }; });
  for (const [index, number] of left.numbers.entries()) if (number !== right.numbers[index]) return number - right.numbers[index];
  if (!left.pre.length || !right.pre.length) return right.pre.length - left.pre.length;
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index++) {
    const [one, other] = [left.pre[index], right.pre[index]];
    if (one === other) continue;
    if (one === undefined || other === undefined) return one === undefined ? -1 : 1;
    const [n, m] = [one, other].map((part) => (/^\d+$/.test(part) ? Number(part) : null));
    if (n !== null && m !== null) return n - m;
    if (n !== null || m !== null) return n !== null ? -1 : 1; // numbers come before words
    return one < other ? -1 : 1;
  }
  return 0;
}

/** The installers for people, in the order Windows, macOS, Linux: [{ platform, arch, kind, url, size, name }]. */
export function installers({ packages = [] }) {
  const order = Object.keys(PLATFORMS);
  return packages.filter(({ kind, url }) => KINDS[kind]?.installs && /^https?:\/\//.test(url)).map((each) => ({ ...each, name: PLATFORMS[KINDS[each.kind].platform] }))
    .sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform) || ARCHITECTURES.indexOf(a.arch) - ARCHITECTURES.indexOf(b.arch));
}

/** The platform a visitor most likely uses, from what the browser says anyway; null on phones and tablets. */
export function platformOf({ userAgent = "", maxTouchPoints = 0 } = {}) {
  if (/Android|iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return null;
  return /Windows/.test(userAgent) ? "win32" : /Macintosh/.test(userAgent) ? "darwin" : /Linux|X11/.test(userAgent) ? "linux" : null;
}
