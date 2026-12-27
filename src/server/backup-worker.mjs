// One task on the backups of a data folder, in a thread of its own: copying,
// checking and slow disks do not hold up the app.
import { parentPort, workerData } from "node:worker_threads";
import { backupRoot, changeRoot, createBackup, listBackups, previewBackup, requireComplete, fingerprint, readManifest, recoveryInfo, backupLosses } from "./backups.mjs";
import { UserError, operational } from "./errors.mjs";
import { emergencyPage } from "./emergency.mjs";
import { outsideSource, rescueCopy, restoreCopy, restoreLive } from "./restore.mjs";

const { dir, task, input } = workerData;
async function save(options) {
  const copy = await createBackup(dir, options);
  requireComplete(copy);
  return { path: copy.path, damaged: [] };
}
const TASKS = {
  // Only the native startup dialog can request these tasks. The board
  // has an explicit route list and never accepts a destination for them.
  suggest: () => recoveryInfo(dir).copy ?? null,
  read: () => emergencyPage(dir, input),
  check: () => {
    const manifest = readManifest(input.folder);
    const lost = backupLosses(input.folder, manifest);
    return { folder: input.folder, confirmation: fingerprint(manifest), createdAt: manifest.createdAt,
      damaged: lost.map(entry => entry.name), accepted: fingerprint(lost) };
  },
  rescue: () => rescueCopy(dir, input.destination),
  copy: () => {
    outsideSource(dir, input.destination);
    return restoreCopy(input.folder, input.destination, { confirmation: input.confirmation, accepted: input.accepted, allowDamaged: !!input.damaged?.length });
  },
  list: () => listBackups(dir),
  move: () => { changeRoot(dir, input.path); return listBackups(dir); },
  create: () => save(),
  daily: () => save({ kind: "daily" }),
  update: () => save({ kind: "before-update", root: backupRoot(dir, { reachable: true }) }),
  preview: () => previewBackup(dir, input.id),
  restore: () => restoreLive(dir, input.id, input.confirmation),
};
try { parentPort.postMessage({ result: await TASKS[task]() }); }
catch (error) {
  let { message, status } = operational(error);
  if (status === 500) { console.error(error); if (error.code) [message, status] = [`Die Sicherung ist fehlgeschlagen (${error.code}).`, 503]; }
  parentPort.postMessage({ error: [message, status] });
}
