// What the command line can do besides starting the app: projects as Markdown
// folders, and backups.
import fs from "node:fs";
import path from "node:path";
import { writeArchive } from "./archive-paths.mjs";
import { identifier } from "./values.mjs";
import { dataFolder } from "./app.mjs";
import { exportFolder, exportZip, importFolder, importZip } from "./archives.mjs";
import { createBackup, requireComplete } from "./backups.mjs";
import { UserError, operational } from "./errors.mjs";
import { rescueCopy, restoreCopy } from "./restore.mjs";
import { openWorkspace } from "./workspace.mjs";

async function withData(folder, run) {
  const db = openWorkspace(dataFolder(folder));
  try { return await run(db); } finally { db.close(); }
}

const COMMANDS = {
  "export-markdown": { usage: "--project ID --out ORDNER|DATEI.zip [--data ORDNER] [--allow-damaged]", needs: ["project", "out"], run: ({ data, project, out, "allow-damaged": allowDamaged }) => withData(data, async (db) => {
    const target = path.resolve(out), id = identifier(project, "Ungültige Projekt-ID.");
    if (!/\.zip$/i.test(target)) return [`${exportFolder(db, id, target, { allowDamaged })} Dateien nach ${target} geschrieben.`];
    const losses = [];
    await writeArchive(target, exportZip(db, id, { allowDamaged, losses }));
    if (losses.length) throw new UserError(`Unvollständiger Export nach ${target}. Fehlende Dateien: ${losses.join(", ")}`, 409);
    return [`ZIP-Datei ${target} geschrieben.`];
  }) },
  "import-markdown": { usage: "--from ORDNER|DATEI.zip [--name NAME] [--exact] [--allow-damaged] [--data ORDNER]", needs: ["from"], run: ({ data, from, name, exact, "allow-damaged": allowDamaged }) => withData(data, async (db) => {
    const source = path.resolve(from), packed = fs.statSync(source, { throwIfNoEntry: false })?.isFile();
    const options = { name, exact, allowDamaged };
    const { projects, incomplete, account = [] } = await (packed ? importZip(db, source, { ...options, fileName: path.basename(source) }) : importFolder(db, source, options));
    if (incomplete) throw new UserError(`Unvollständig importiert: ${projects.map(entry => `#${entry.id} ${entry.name} (${(entry.damaged ?? []).join(", ")})`).join(", ")}`, 409);
    return [...projects.flatMap((project) => [`Projekt „${project.name}“ (#${project.id}): ${packed ? `${project.items} Einträge, ${project.attachments} Dateien` : `${project.notes} Notizen, ${project.topics} Ordner als Themen, ${project.attachments} weitere Dateien`}, ${project.links} Verbindungen. KI-Zugriff gesperrt.`,
      ...(project.properties.length ? [`Nicht übernommene Eigenschaften: ${project.properties.join(", ")}`] : []), ...(project.unresolved.length ? [`Nicht aufgelöste Wikilinks: ${project.unresolved.join(", ")}`] : []),
      ...project.skipped.map((line) => `Übersprungen: ${line}`), ...project.warnings.map((line) => `Hinweis: ${line}`)]), ...account.map((line) => `Nur in der ZIP-Datei: ${line}`)];
  }) },
  backup: { usage: "[--backup-dir ORDNER] [--daily] [--data ORDNER]", needs: [], async run({ data, "backup-dir": root, daily }) {
    const { created, path: folder, manifest } = await createBackup(dataFolder(data), { kind: daily ? "daily" : "manual", ...(root && { root: path.resolve(root) }) });
    requireComplete({ path: folder, manifest });
    return [`${created ? "Sicherung erstellt" : "Tägliche Sicherung vorhanden"}: ${folder}`];
  } },
  rescue: { usage: "--data ORDNER --out NEUER_ORDNER", needs: ["data", "out"], run({ data, out }) {
    const copy = rescueCopy(path.resolve(data), path.resolve(out));
    return [`Sicherung wiederhergestellt: ${copy.path} (Schema ${copy.schema}, ${copy.files} Dateien)`];
  } },
  restore: { usage: "--from SICHERUNG --data NEUER_ORDNER [--allow-damaged]", needs: ["from", "data"], run({ from, data, "allow-damaged": allowDamaged }) {
    const { path: folder, schema, files, damaged } = restoreCopy(path.resolve(from), path.resolve(data), { allowDamaged });
    if (damaged) throw new UserError(`Unvollständig wiederhergestellt in ${folder}. Fehlende Dateien: ${damaged.join(", ")}`);
    return [`Sicherung wiederhergestellt: ${folder} (Schema ${schema}, ${files} Dateien)`];
  } },
};
const STARTS = ["astwerk [--data ORDNER] [--port N] [--demo]", "astwerk mcp [--data ORDNER] [--app NAME | --review-project ID]"];

/** Runs a command and returns the exit code. */
export async function runCommand(name, values) {
  const known = Object.hasOwn(COMMANDS, name), { needs, run } = known ? COMMANDS[name] : {}, usage = (each) => `astwerk ${each} ${COMMANDS[each].usage}`;
  if (!known || needs.some((option) => !values[option])) { console.error(`Aufruf: ${(known ? [usage(name)] : [...STARTS, ...Object.keys(COMMANDS).map(usage)]).join("\n        ")}`); return 2; }
  try { for (const line of await run(values)) console.log(line); return 0; } catch (error) {
    const { status, message } = operational(error);
    // What nobody foresaw is shown with all that helps to find it.
    console.error(status === 500 && !(error instanceof UserError) ? error : message);
    return 1;
  }
}
