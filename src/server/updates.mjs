// Updates of the installed app. A static file on the website names the newest
// version; the packages themselves lie on a download address. Both answer
// everybody alike, and the request says nothing about this computer: no
// version, no identifier, no cookie. Nothing is installed unless the version
// file carries a valid signature and the package matches it. Without a network
// Astwerk simply stays as it is.
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { UserError } from "./errors.mjs";
import { BodyTooLarge, discardBody, responseChunks, responseText } from "./response-body.mjs";
import { MiB } from "./limits.mjs";
import { rename } from "./rename.mjs";
import { ARCHITECTURES, KINDS, compareVersions, isVersion } from "../shared/release.mjs";
import { isObject } from "./values.mjs";
import { VERSION } from "./version.mjs";

const SPACE_RESERVE = 64 * MiB;
const HOUR = 3_600_000, FILE_LIMIT = MiB / 4, PACKAGE_LIMIT = 2048 * MiB;
export const MODES = ["auto", "notify", "off"];

/** What the signature covers: every field besides the signatures, in their order in the file. */
export const signedBytes = ({ signatures: _, ...release }) => Buffer.from(`astwerk-release-1\n${JSON.stringify(release)}`);
const publicKey = (text) => createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });

/** Someone else answered, or the file is not what was released. Nothing of it is used. */
const rejected = (message) => Object.assign(new UserError(message, 502), { state: "rejected" });
const offline = (message) => Object.assign(new UserError(message, 503), { state: "offline" });

/** The content of a version file, if one of the known keys signed it. */
export function verifiedRelease(text, keys) {
  if (Buffer.byteLength(text) > FILE_LIMIT) throw rejected("Die Versionsdatei ist zu groß.");
  let value;
  // Networks with a login page answer every address with their own page. That is no attack, only no connection.
  try { value = JSON.parse(text); } catch { throw offline("Unter der Update-Adresse antwortet keine Versionsdatei."); }
  const { signatures } = isObject(value) ? value : {}, bytes = isObject(value) && signedBytes(value);
  const genuine = Array.isArray(signatures) && signatures.some((each) => isObject(each) && typeof each.value === "string" && Object.hasOwn(keys, each.key) && verify(null, bytes, publicKey(keys[each.key]), Buffer.from(each.value, "base64")));
  if (!genuine) throw rejected("Die Versionsdatei ist nicht von Astwerk unterschrieben. Es wurde nichts geladen.");
  if (!isVersion(value.version) || !Array.isArray(value.packages)) throw rejected("Die Versionsdatei ist unvollständig.");
  return value;
}
/** Both the website and the app use versioned R2 objects. Even a signed
 * manifest may contain a publishing mistake, such as a staging URL. */
export function checkPackage(pack, version, downloads) {
  const { url, size, sha256, kind, platform, arch } = pack ?? {};
  const base = downloads + version + "/";
  if (typeof url !== "string" || !url.startsWith(base) || !/^[\w.-]+$/.test(url.slice(base.length)) || URL.parse(url)?.href !== url) {
    throw rejected("Das Paket liegt nicht auf der Download-Adresse von Astwerk.");
  }
  if (!Object.hasOwn(KINDS, kind) || KINDS[kind].platform !== platform || !ARCHITECTURES.includes(arch) || !url.endsWith("." + kind) ||
      !Number.isSafeInteger(size) || size < 1 || size > PACKAGE_LIMIT || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw rejected("Die Angaben zum Paket sind unvollständig.");
  }
  return pack;
}
export function hashOf(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    fs.createReadStream(file, { highWaterMark: MiB }).on("error", reject).on("data", (chunk) => hash.update(chunk)).on("end", () => resolve(hash.digest("hex")));
  });
}

/** Only encrypted addresses; without encryption at most this computer itself, for rehearsals. */
const isSafe = (address) => { const { protocol, hostname } = new URL(address); return protocol === "https:" || (protocol === "http:" && hostname === "127.0.0.1"); };

/**
 * `source`: { feed, downloads, keys, manual } of the release; without a key there is nothing to trust, so nothing is asked.
 * `manual` names the systems that only say there is something new, such as macOS as long as Apple's signature is missing.
 * `install`: { kind, run(file, { check, restart }) } of the desktop app, or null where Astwerk cannot replace itself.
 * `before`: saves what the new version might change. If that fails, the present version stays.
 */
export function updater({ source, folder, install: offered = null, before, onInstalledRelease, version = VERSION, arch = process.arch, request = fetch }) {
  const { feed, downloads, keys = {}, manual = [] } = source, install = manual.includes(KINDS[offered?.kind]?.platform) ? null : offered, ready = !!Object.keys(keys).length && isSafe(feed) && isSafe(downloads) && downloads.endsWith("/");
  const settings = path.join(folder, "einstellungen.json"), stored = path.join(folder, "version.json");
  let state = ready ? "idle" : "unavailable", release = null, pack = null, progress = null, error = null, running = null;

  // Preserve unknown files and never follow a link when staging, resuming
  // or reading the setting that can enable automatic installation.
  const invalidPath = () => rejected("Der Updateordner enthält eine ungültige Verknüpfung. Bitte den Ordner prüfen.");
  function directory() {
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw invalidPath();
    return !!stat;
  }
  function regular(file) {
    directory();
    const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (stat && (!stat.isFile() || stat.nlink !== 1n)) throw invalidPath();
    return stat;
  }
  function read(file) {
    const stat = regular(file);
    if (stat?.size > FILE_LIMIT) throw rejected("Die Versionsdatei ist zu groß.");
    return fs.readFileSync(file, "utf8");
  }
  function known() {
    try {
      const value = JSON.parse(read(settings));
      return { mode: MODES.includes(value.mode) ? value.mode : "off", checked: value.checked ?? null };
    } catch (error) {
      return { mode: error.code === "ENOENT" ? "auto" : "off", checked: null };
    }
  }
  function save(file, text) {
    regular(file);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const stage = `${file}.${randomUUID()}.neu`;
    try {
      fs.writeFileSync(stage, text, { flag: "wx", mode: 0o600, flush: true });
      rename(stage, file);
    } catch (error) {
      if (error.code !== "EEXIST") fs.rmSync(stage, { force: true });
      throw error;
    }
  }
  const remember = (values) => save(settings, JSON.stringify({ ...known(), ...values }));
  const fileFor = ({ sha256, kind }) => path.join(folder, `${sha256.slice(0, 32)}.${kind}`);
  /** Leaves only what the current package still needs. */
  function clear(keep = null) {
    if (!directory()) return;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9]{32}\.(AppImage|exe|zip)(?:\.teil)?$/.test(entry.name)) continue;
      const file = path.join(folder, entry.name);
      if (!keep || !file.startsWith(fileFor(keep))) fs.rmSync(file, { force: true });
    }
    if (!keep && regular(stored)) fs.rmSync(stored, { force: true });
  }

  /** The package this installation can put in its own place. Without one, the person fetches the new version from the website. */
  function packageIn({ packages, version }) {
    const found = install && packages.find((each) => isObject(each) && each.kind === install.kind && each.platform === KINDS[install.kind].platform && each.arch === arch);
    if (!found) return null;
    return checkPackage(found, version, downloads);
  }
  const forget = () => { release = pack = null; clear(); };
  /** Takes over a genuine version file. Older versions and the present one are never offered. */
  function consider(text) {
    const found = verifiedRelease(text, keys);
    if (release && compareVersions(found.version, release.version) < 0)
      throw offline("Die angebotene Version ist älter als das bereits bekannte Update.");
    if (found.version === version && found.skillDigests) {
      // Only after the new board has actually started, never at download time.
      try { onInstalledRelease?.(text, found.skillDigests); } catch { /* Optional, independent of the update. */ }
    }
    if (compareVersions(found.version, version) <= 0) { forget(); return false; }
    pack = packageIn(found);
    release = found;
    return true;
  }

  async function get(address, signal, headers) {
    let response;
    try { response = await request(address, { headers: { "User-Agent": "Astwerk", ...headers }, redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal }); }
    catch { throw offline("Keine Verbindung zur Update-Adresse."); }
    if (response.ok) return response;
    discardBody(response.body);
    throw Object.assign(offline(`Die Update-Adresse antwortet mit ${response.status}.`), { gone: response.status === 404 });
  }
  async function readFeed() {
    const signal = AbortSignal.timeout(20_000), response = await get(feed, signal, { Accept: "application/json" });
    try { return await responseText(response, signal, FILE_LIMIT); }
    catch (error) {
      if (error instanceof BodyTooLarge) throw rejected("Die Versionsdatei ist zu groß.");
      throw offline("Die Verbindung zur Update-Adresse ist abgebrochen.");
    }
  }
  /** Fetches the package next to its name; an interrupted transfer goes on where it stopped. */
  async function fetchPackage() {
    const target = fileFor(pack), part = `${target}.teil`, control = new AbortController();
    const previous = regular(part);
    let done = Number(previous?.size ?? 0), stalled;
    if (done >= pack.size) done = 0;
    const alive = () => { clearTimeout(stalled); stalled = setTimeout(() => control.abort(), 60_000); };
    alive();
    try {
      const space = fs.statfsSync(folder);
      if (space.bavail * space.bsize < pack.size - done + SPACE_RESERVE)
        throw new UserError("Zu wenig Speicherplatz für das Update. Bitte später erneut versuchen.", 507);
      const response = await get(pack.url, control.signal, done ? { Range: `bytes=${done}-` } : {});
      if (response.status !== 206 || !response.headers.get("content-range")?.startsWith(`bytes ${done}-`)) done = 0;
      let out;
      try {
        const current = regular(part);
        if (previous?.ino !== current?.ino || previous?.dev !== current?.dev || previous?.ctimeNs !== current?.ctimeNs) throw invalidPath();
        const flags = fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
        // Windows cannot empty a file that was opened for appending.
        out = fs.openSync(part, flags | (!current ? fs.constants.O_CREAT | fs.constants.O_EXCL : done ? fs.constants.O_APPEND : 0), 0o600);
        const opened = fs.fstatSync(out, { bigint: true });
        if (!opened.isFile() || opened.nlink !== 1n || (current && (opened.dev !== current.dev || opened.ino !== current.ino))) throw invalidPath();
        if (current && !done) fs.ftruncateSync(out, 0);
      } catch (problem) {
        if (out !== undefined) fs.closeSync(out);
        discardBody(response.body);
        throw problem;
      }
      try {
        for await (const chunk of responseChunks(response, control.signal)) {
          alive();
          done += chunk.length;
          if (done > pack.size) break;
          for (let at = 0; at < chunk.length;) {
            const written = fs.writeSync(out, chunk, at);
            if (!written) throw Object.assign(new Error(), { syscall: "write", code: "EIO" });
            at += written;
          }
          progress = { done, total: pack.size };
        }
      } catch (problem) {
        if (problem.syscall === "write" || ["ENOSPC", "EDQUOT"].includes(problem.code)) throw problem;
        throw offline("Die Verbindung ist beim Laden abgebrochen.");
      } finally { fs.closeSync(out); }
      if (done < pack.size) throw offline("Die Verbindung ist beim Laden abgebrochen.");
      await checkFile(part);
      rename(part, target);
    } catch (problem) {
      // Only a network interruption is resumable. Release the space on disk errors.
      if (problem.status === 507 || ["ENOSPC", "EDQUOT"].includes(problem.code)) {
        fs.rmSync(part, { force: true });
        throw new UserError("Zu wenig Speicherplatz für das Update. Bitte später erneut versuchen.", 507);
      }
      if (problem.syscall === "write") {
        fs.rmSync(part, { force: true });
        throw new UserError(`Das Update lässt sich nicht speichern (${problem.code}).`, 507);
      }
      throw problem;
    } finally { clearTimeout(stalled); }
  }
  async function checkFile(file) {
    const before = regular(file);
    const valid = before && Number(before.size) === pack.size && await hashOf(file) === pack.sha256;
    const after = regular(file);
    if (before?.dev !== after?.dev || before?.ino !== after?.ino || before?.ctimeNs !== after?.ctimeNs) throw invalidPath();
    if (valid) return;
    fs.rmSync(file, { force: true });
    throw rejected("Das geladene Paket stimmt nicht mit der unterschriebenen Prüfsumme überein. Es wurde gelöscht.");
  }

  /** One thing at a time; meanwhile everyone else only learns how far it is. */
  const exclusive = (task) => (running ? Promise.resolve(answer()) : running = (async () => {
    error = null;
    try { await task(); }
    catch (problem) {
      // Without a network, what was already known or loaded is still there.
      state = problem.state !== "offline" ? problem.state ?? "failed" : !release ? "offline" : pack && fs.existsSync(fileFor(pack)) ? "ready" : "available";
      error = problem instanceof UserError ? problem.message : "Das Update ist fehlgeschlagen.";
      if (!(problem instanceof UserError)) console.error(problem);
    } finally { progress = running = null; }
    return answer();
  })());

  const search = async () => {
    state = "checking";
    let text, newer = false;
    try { newer = consider(text = await readFeed()); }
    catch (problem) {
      // The website offers no version any more. So a known one was taken back, and it must not be installed later on.
      if (!problem.gone) throw problem;
      forget();
    }
    remember({ checked: new Date().toISOString() });
    if (!newer) { state = "current"; return; }
    state = "available";
    save(stored, text);
    if (!pack) return;
    clear(pack);
    if (fs.existsSync(fileFor(pack))) { await checkFile(fileFor(pack)); state = "ready"; }
  };
  const fetchIt = async () => {
    if (state === "ready") return;
    if (!pack) throw new UserError("Für diese Installation gibt es kein Paket. Die neue Version steht auf der Website.", 409);
    state = "downloading";
    progress = { done: 0, total: pack.size };
    await fetchPackage();
    state = "ready";
  };
  /** Checks the signature and the file once more: both may have lain on this computer for days. */
  const installIt = async (restart) => {
    if (!pack || state !== "ready") throw new UserError("Es ist noch kein Update bereit.", 409);
    state = "installing";
    if (!consider(read(stored)) || !pack) throw new UserError("Es ist noch kein Update bereit.", 409);
    await checkFile(fileFor(pack));
    try { await before?.(); }
    catch ({ message }) { throw Object.assign(new UserError(`Vor dem Update ließ sich keine Sicherung anlegen: ${message} Astwerk läuft unverändert weiter.`, 503), { state: "ready" }); }
    await checkFile(fileFor(pack));
    try { await install.run(fileFor(pack), { check: checkFile, restart }); }
    catch (problem) { if (problem.state) throw problem; console.error(problem); throw new UserError(`Das Update ließ sich nicht einspielen (${problem.code ?? problem.message}). Astwerk läuft unverändert weiter.`, 500); }
    state = "installed";
  };

  /** What an earlier run downloaded stays usable without a network. */
  function resume() {
    if (!ready || !fs.existsSync(folder)) return;
    try { if (regular(stored) && consider(read(stored))) state = pack && regular(fileFor(pack)) ? "ready" : "available"; }
    catch { state = "rejected"; }
  }
  resume();

  const answer = () => ({ state, version, mode: known().mode, checked: known().checked, error, progress, replaces: !!install,
    release: release && { version: release.version, released: release.released ?? null, notes: isObject(release.notes) ? release.notes : {}, size: pack?.size ?? null } });
  const usable = () => { if (!ready) throw new UserError("Für diese Installation sind keine Updates eingerichtet.", 409); };
  const automatic = async () => {
    const { mode, checked } = known();
    if (!ready || mode === "off" || running) return;
    // Also while an update waits: a newer one replaces it, and one that was taken back disappears.
    if (!(Math.abs(Date.now() - Date.parse(checked)) < 20 * HOUR)) await exclusive(search);
    if (mode === "auto" && known().mode === "auto" && pack && state === "available") await exclusive(fetchIt);
  };

  return {
    state: answer,
    check() { usable(); return exclusive(search); },
    download() { usable(); return exclusive(fetchIt); },
    install({ restart = true } = {}) { usable(); return exclusive(() => installIt(restart)); },
    change({ mode }) {
      if (!MODES.includes(mode)) throw new UserError("Unbekannte Einstellung für Updates.");
      remember({ mode });
      return answer();
    },
    /** With "auto", a finished update is put in place when the person closes Astwerk. */
    waiting: () => state === "ready" && known().mode === "auto",
    /** Looks about once a day, never in the way of the start. An hour later it tries again if there was no network. */
    start({ first = 15_000, every = HOUR } = {}) {
      const soon = setTimeout(automatic, first), later = setInterval(automatic, every);
      soon.unref(); later.unref();
      return () => { clearTimeout(soon); clearInterval(later); };
    },
    automatic,
  };
}
