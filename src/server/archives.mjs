// Projects as Markdown folders: as one ZIP file to download, as a folder on
// this computer, and back as new projects. An archive comes from elsewhere:
// none of its paths is ever written to the disk, everything it may cost has a
// limit, and all of its projects are taken over or none.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { accountIn, accountProjects } from "./account-archive.mjs";
import { blobPath, blobSize, digestOf, readBlob } from "./blobs.mjs";
import { once } from "./board-receipts.mjs";
import { folderWriter, selection } from "./archive-paths.mjs";
import { UserError, missing } from "./errors.mjs";
import { checkJsonSize, exportVersion, filesOf, finishBatch, importContent, importProject, projectData, withAttachment } from "./exchange.mjs";
import { FILE_LIMIT, IMPORT_LIMIT, MiB, alpha } from "./limits.mjs";
import { name as checkedName, prefix } from "./values.mjs";
import { sha, verify } from "./timeline.mjs";
import { project, projects } from "./projects.mjs";
import { META, isCopy, namer, noteName, vaultFiles } from "./vault.mjs";
import { copiesIn, isHidden, readCopy, readVault } from "./vault-import.mjs";
import { MOST_FILES, openZip, zipStream } from "./zip-files.mjs";

export const limits = () => (alpha() ? { upload: IMPORT_LIMIT, unpacked: IMPORT_LIMIT, largest: FILE_LIMIT, longest: IMPORT_LIMIT, files: 20_000 }
  : { upload: 2048 * MiB, unpacked: 4096 * MiB, largest: 200 * MiB, longest: 512 * MiB, files: MOST_FILES });
/** Up to here the copy for an exact restore repeats the attachments; above, that would double the archive. */
const REPEATED = 16 * MiB;
const LISTED = 100;

// ── Export ──────────────────────────────────────────────────

function* projectFiles(db, id, { data = projectData(db, id), partial = false } = {}) {
  const files = new Set(), fileRefs = {};
  for (const entry of data.items) if (entry.file && !files.has(entry.file)) {
    withAttachment(entry, () => blobPath(db, entry.file));
    files.add(entry.file);
  }
  const places = new Map(Array.from(files, (sha) => [sha, blobPath(db, sha)])), size = files.values().reduce((sum, sha) => sum + blobSize(db, sha), 0);
  for (const file of vaultFiles(data)) {
    if (file.sha) fileRefs[file.sha] = file.path;
    yield { ...file, file: places.get(file.sha) };
  }
  if (partial) return;
  const copy = size > REPEATED ? { ...data, files: {}, fileRefs } : { ...data, files: Object.fromEntries(Array.from(files, (file) => [file, readBlob(db, { file }).toString("base64")])) };
  yield { path: `${META}/${noteName(data.project.name, "projekt")}.astwerk.json`, bytes: Buffer.from(JSON.stringify(copy)) };
}
const missingFile = entry => `#${entry.id} ${entry.fileName ?? entry.title} (${entry.file})`;
const incomplete = lost => new UserError(`Fehlende oder beschädigte Anhänge: ${lost.join(", ")}`, 409);

/** Check all attachments before the first ZIP header. Stream the hashes so a
 * large file cannot block the board. Recheck the revision after every scan. */
async function scanExport(db, id, { json = false, history = false, expected } = {}) {
  const { version, entries } = db.read(() => ({
    version: exportVersion(db, id, expected),
    entries: db.all("SELECT id, title, file, file_name AS fileName FROM items WHERE project_id=? AND deleted IS NULL AND file IS NOT NULL ORDER BY id", id),
  }));
  const damaged = new Set(), seen = new Set();
  for (const { file } of entries) if (!seen.has(file)) {
    seen.add(file);
    try {
      const digest = createHash("sha256");
      for await (const chunk of fs.createReadStream(blobPath(db, file))) digest.update(chunk);
      if (digest.digest("hex") !== file) damaged.add(file);
    } catch (error) {
      if (error.status !== 404 && error.code !== "ENOENT") throw error;
      damaged.add(file);
    }
  }
  return db.read(() => {
    exportVersion(db, id, version);
    const lost = entries.filter(entry => damaged.has(entry.file)).map(missingFile);
    const historyDamage = history && !!verify(db, id).length;
    if (json && !lost.length) checkJsonSize(db, projectData(db, id));
    return { damaged, report: { version, lost, historyDamage, confirmation: sha(JSON.stringify([version, lost, historyDamage])) } };
  });
}
export async function checkExport(db, id, options) {
  return (await scanExport(db, id, { ...options, history: true })).report;
}

/** One project or, without `id`, every one, each in a folder of its own. */
export async function* exportZip(db, id, { allowDamaged = false, losses = [], confirmation, expected } = {}) {
  const chosen = id === undefined ? projects(db) : [project(db, id)], unique = namer(), checked = [];
  if (!chosen.length) throw missing("Es gibt noch keine Projekte.");
  const generation = db.generation();
  for (const { id: each, name } of chosen) {
    const { damaged, report } = await scanExport(db, each, { history: !!confirmation, expected });
    if (confirmation && confirmation !== report.confirmation) throw new UserError("Das Projekt hat sich geändert. Bitte den Export erneut starten.", 409);
    if (report.lost.length && !allowDamaged) throw incomplete(report.lost);
    for (const line of report.lost) losses.push(line);
    checked.push({ each, name, damaged, ...report });
  }
  yield* zipStream((function* () {
    for (const { each, name, damaged, version, lost } of checked) {
      const folder = unique("", noteName(name, "Projekt"));
      const data = db.read(() => { exportVersion(db, each, version); return projectData(db, each); });
      if (lost.length) {
        for (const entry of data.items) if (damaged.has(entry.file)) entry.file = entry.fileName = entry.mime = null;
        yield { path: `${folder}/${META}/FEHLENDE-DATEIEN.txt`, bytes: Buffer.from(lost.join("\n")) };
      }
      for (const file of projectFiles(db, each, { data, partial: !!lost.length })) yield { ...file, path: `${folder}/${file.path}` };
    }
    if (generation !== db.generation()) throw new UserError("Das Projekt hat sich geändert. Bitte den Export erneut starten.", 409);
  })());
}
export const exportName = (db, id) => `${id === undefined ? `Astwerk-Export ${new Date().toISOString().slice(0, 10)}` : noteName(project(db, id).name, "Projekt")}.zip`;

/** Writes one project into a new or empty folder; answers with the number of files. */
export function exportFolder(db, id, target, { allowDamaged = false } = {}) {
  const data = projectData(db, id), lost = [], checked = new Map();
  for (const entry of data.items) {
    if (!entry.file) continue;
    if (!checked.has(entry.file)) {
      try { checked.set(entry.file, digestOf(blobPath(db, entry.file)) === entry.file); }
      catch (error) {
        if (error.status !== 404 && error.code !== "ENOENT") throw error;
        checked.set(entry.file, false);
      }
    }
    if (checked.get(entry.file)) continue;
    lost.push(missingFile(entry));
    entry.file = entry.fileName = entry.mime = null;
  }
  if (lost.length && !allowDamaged) throw incomplete(lost);
  const write = folderWriter(target);
  let count = 0;
  if (lost.length) write(`${META}/FEHLENDE-DATEIEN.txt`, lost.join("\n"));
  for (const { path: name, sha, bytes = readBlob(db, { file: sha }) } of projectFiles(db, id, { data, partial: !!lost.length })) {
    write(name, bytes);
    count++;
  }
  if (lost.length) throw new UserError(`Unvollständiger Export nach ${target}. Fehlende Dateien: ${lost.join(", ")}`, 409);
  return count;
}

// ── Import ──────────────────────────────────────────────────

/** Tries each project of an online account on its own and takes it back. What does not pass is named, before and after the import, and holds up none of the others. */
function admitted(db, { read, notes }) {
  const undone = new Error("undone"), refused = [];
  const passing = read.filter(({ data }) => {
    try { db.write(() => { importProject(db, data, { actor: "Markdown-Import" }); throw undone; }); }
    catch (error) {
      if (error === undone) return true;
      // Anything else, such as a full disk, says nothing about the project.
      if (!(error instanceof UserError) || ![400, 413, 415].includes(error.status)) throw error;
      refused.push({ name: data.project.name, error });
      return false;
    }
  });
  if (!passing.length) throw refused[0].error;
  return { read: passing, notes: [...refused.map(({ name, error }) => `Projekt „${name}“. ${error.message}`), ...notes] };
}

/** Turns folders, { name, files }, into new projects; with `preview` it only says what they would become. `account`: the projects of an online account, which have been read already, and what stays in its archive. */
async function take(db, folders, { name, preview = false, exact = false, account = null, skipped = [], warnings = [], request, check, fingerprint, confirmation, allowDamaged = false }) {
  const { largest, longest } = limits(), restorable = !account && folders.every(({ files }) => copiesIn(files).length === 1);
  let read = account?.read ?? [];
  for (const { name: called, files } of folders) read.push(exact ? readCopy(files, { largest, longest }) : await readVault(files, { name: called, largest, longest }));
  // An import checks every attachment as it stores it. One that was changed spoils the whole archive of an account, not only its project.
  if ((exact && preview) || account) for (const { data } of read) for (const bytes of filesOf(data.files).values()) bytes();
  check?.();
  if (account) ({ read, notes: account.notes } = admitted(db, account));
  const losses = read.flatMap(({ data, report }) => (report.damaged ?? []).map(file => `${data.project.name}/${file}`));
  const consent = losses.length ? sha(JSON.stringify([fingerprint, name, losses])) : null;
  if (consent && !preview && !allowDamaged && confirmation !== consent) throw incomplete(losses);
  if (confirmation !== undefined && confirmation !== consent) throw new UserError("Die Datei hat sich seit der Vorschau geändert. Bitte erneut auswählen.", 409);
  const run = (saved) => {
    const taken = new Set(projects(db).map((each) => each.name.toLowerCase())), short = (list) => (list.length > LISTED ? [...list.slice(0, LISTED), `… und ${list.length - LISTED} weitere`] : list);
    const batch = exact && !preview && !saved && read.length > 1 ? { ids: new Map(), bodies: [] } : null;
    const imported = read.map(({ data, report }, place) => {
      const wanted = checkedName((read.length === 1 && name?.trim()) || data.project.name);
      let free = saved ? project(db, saved[place]).name : wanted;
      for (let n = 2; !saved && taken.has(free.toLowerCase()); n++) {
        const suffix = ` (${n})`;
        free = prefix(wanted, 200 - suffix.length) + suffix;
      }
      taken.add(free.toLowerCase());
      data.project.name = free;
      const id = preview ? null : saved ? saved[place] : importProject(db, data, { actor: "Markdown-Import", batch }).id;
      const { notes = [], links } = importContent(data);
      return { name: free, id, items: data.items.length + notes.length, ...report, notes: report.notes + notes.length, links: links.length + notes.length, properties: short(report.properties), unresolved: short(report.unresolved), ambiguous: short(report.ambiguous),
        // What concerns the whole archive stands with its first project.
        skipped: short([...place ? [] : skipped, ...report.skipped]), warnings: short([...place ? [] : warnings, ...report.warnings, ...free === wanted ? [] : [`Es gibt schon ein Projekt „${wanted}“. Das neue heißt „${free}“.`]]) };
    });
    if (batch) finishBatch(db, batch);
    check?.();
    return imported;
  };
  // An archive report may be much larger than a receipt. Keep only the IDs
  // and rebuild the report from the same bytes when the answer was lost.
  const commit = () => {
    if (!request) return run();
    let result;
    const ids = once(db, "import_archive", request, () => {
      result = run();
      return result.map(({ id }) => id);
    });
    return result ?? run(ids);
  };
  return { preview, restorable, ...(account && { account: account.notes }), ...(consent && { incomplete: true, confirmation: consent }), projects: preview ? run() : db.write(commit) };
}

/** The files of an archive worth reading. A folder around all of them is taken off; `root` is its name. */
function unpack(zip) {
  const { unpacked, largest } = limits(), skipped = [], warnings = [], files = [], seen = new Set();
  let total = 0, count = 0;
  for (const [name, { size, mode, encrypted }] of zip.entries) {
    const file = name.replaceAll("\\", "/"), key = file.normalize("NFC").toLowerCase();
    if (name.endsWith("/")) continue;
    count++;
    if (/^\/|^[a-z]:|\p{Cc}/iu.test(file) || file.split("/").includes("..")) skipped.push(`${name}: unzulässiger Pfad`);
    else if ((mode & 0o170000) === 0o120000) skipped.push(`${file}: symbolische Verknüpfung`);
    // What nobody sees is only counted.
    else if (isHidden(file)) { if (!file.startsWith("__MACOSX/")) files.push({ path: file, size: 0 }); }
    else if (encrypted) throw new UserError("Verschlüsselte ZIP-Dateien werden nicht unterstützt.", 415);
    // A copy that is too large says so itself, if it is needed.
    else if (size > largest && !isCopy(file)) skipped.push(`${file}: größer als ${Math.floor(largest / MiB)} MiB`);
    else {
      if ((total += size) > unpacked) throw new UserError(`Entpackt ist der Ordner größer als ${Math.floor(unpacked / MiB)} MiB.`, 413);
      if (seen.has(key)) warnings.push(`${file}: Name kommt mehrfach vor (nur Groß-/Kleinschreibung oder Unicode-Form verschieden)`);
      seen.add(key);
      files.push({ path: file, size, read: () => zip.read(name) });
    }
  }
  if (!count) throw new UserError("Die ZIP-Datei ist leer.", 415);
  // Packing a folder puts it around everything. One with a note of its own is a topic, unless it is a project of ours.
  const shown = files.filter(({ path: file }) => !isHidden(file)).map(({ path: file }) => file.normalize("NFC")), [root] = (shown[0] ?? "").normalize("NFC").split("/");
  if (!root || !shown.every((file) => file.startsWith(`${root}/`)) || (shown.includes(`${root}/${root}.md`) && !shown.includes(`${root}/${META}/Projekt.md`))) return { files, skipped, warnings };
  return { files: files.map((file) => (file.path.normalize("NFC").startsWith(`${root}/`) ? { ...file, path: file.path.slice(file.path.indexOf("/") + 1) } : file)), root, skipped, warnings };
}

/** Imports a ZIP file as new projects: one, or one for each folder of an export of several. */
export async function importZip(db, file, { fileName = "", ...options } = {}) {
  const source = typeof file === "number" ? null : selection(file).open();
  let zip;
  try {
    zip = openZip(source?.fd ?? file, limits().files);
    const { files, root, ...remarks } = unpack(zip), manifest = accountIn(files);
    if (manifest) {
      return await take(db, [], { ...options, ...remarks, exact: true, account: accountProjects(files, manifest, limits()), check: source?.verify });
    }
    const tops = [...Map.groupBy(files, (each) => each.path.split("/")[0])].filter(([, inside]) => !inside.every((each) => isHidden(each.path)));
    const several = tops.length && tops.every(([top, inside]) => inside.some((each) => each.path === `${top}/${META}/Projekt.md`));
    const folders = several ? tops.map(([top, inside]) => ({ name: top, files: inside.map((each) => ({ ...each, path: each.path.slice(top.length + 1) })) }))
      : [{ name: root ?? (fileName.replace(/\.zip$/i, "").trim() || undefined), files }];
    return await take(db, folders, { ...options, ...remarks, check: source?.verify });
  } finally { zip?.close(); source?.close(); }
}
/** Imports a folder of this computer the same way. Hidden files and symbolic links stay out. */
export function importFolder(db, source, { name, exact, allowDamaged } = {}) {
  const { largest, unpacked, files: limit } = limits(), files = [], skipped = [], checks = [], pending = [""];
  let total = 0;
  while (pending.length) {
    const folder = pending.pop(), dir = path.join(source, folder), selected = selection(dir, true);
    checks.push(selected.check);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = folder ? `${folder}/${entry.name}` : entry.name, place = path.join(source, file);
      if (isHidden(entry.name)) continue;
      if (checks.length + pending.length >= limit + 1) throw new UserError("Der Ordner ist für einen Import zu groß.");
      if (entry.isDirectory()) { pending.push(file); continue; }
      if (!entry.isFile()) { skipped.push(`${file}: keine reguläre Datei`); continue; }
      const { size, read, check } = selection(place);
      if (size > largest && !isCopy(file)) { skipped.push(`${file}: größer als ${largest / MiB} MiB`); continue; }
      if ((total += size) > unpacked) throw new UserError("Der Ordner ist für einen Import zu groß.");
      checks.push(check);
      files.push({ path: file, size, read });
    }
    selected.check();
  }
  const check = () => { for (const verify of checks) verify(); };
  return take(db, [{ name: path.basename(path.resolve(source)), files }], { name, exact, skipped, check, allowDamaged });
}

/** Upload into a private, already unlinked file. The reader borrows the
 * same open descriptor until its work ends. No cleanup by name or age. */
export async function received(db, req, use) {
  const { upload } = limits(), folder = path.join(fs.realpathSync(db.dir), "import-tmp");
  const file = path.join(folder, `${randomUUID()}.zip`), sum = createHash("sha256");
  const unsafe = () => new UserError("Das Arbeitsverzeichnis für den Import ist nicht sicher verfügbar.", 409);
  const identity = place => fs.lstatSync(place, { bigint: true, throwIfNoEntry: false });
  const same = (a, b) => a.dev === b?.dev && a.ino === b.ino;
  let handle, size = 0;
  try {
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      const parent = identity(folder);
      if (!parent?.isDirectory() || fs.realpathSync(folder) !== folder) throw unsafe();
      handle = await fs.promises.open(file, "wx+", 0o600);
      const made = fs.fstatSync(handle.fd, { bigint: true });
      if (!same(parent, identity(folder)) || !same(made, identity(file)) || made.nlink !== 1n) throw unsafe();
      // Even if Astwerk stops during the upload, no project file is left.
      fs.unlinkSync(file);
      if (process.platform !== "win32" && fs.fstatSync(handle.fd).nlink !== 0) throw unsafe();
      await pipeline(req, async pieces => {
        for await (const piece of pieces) {
          if ((size += piece.length) > upload) throw new UserError("Anfrage ist zu groß", 413);
          sum.update(piece);
          await handle.writeFile(piece);
        }
      });
      if (fs.fstatSync(handle.fd).size !== size) throw unsafe();
    } catch (error) {
      if (error instanceof UserError) throw error;
      if (error.code === "ENOSPC") throw new UserError("Auf dem Datenträger ist nicht genug Platz für diesen Import.", 507);
      if (!handle) throw unsafe();
      throw new UserError("Die Übertragung wurde abgebrochen.");
    }
    return await use(handle.fd, sum.digest("hex").slice(0, 32));
  } finally { await handle?.close(); }
}
