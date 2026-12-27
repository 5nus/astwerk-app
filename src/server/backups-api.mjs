// The backups of a running app: those a person asks for on the settings page,
// the one of every day and the one before an update. The work is done in a
// thread of its own (backup-worker.mjs); here is who waits for whom.
import { Worker } from "node:worker_threads";
import { UserError } from "./errors.mjs";

const HOUR = 3_600_000;

export function backupKeeper(db) {
  const workers = new Set(), timers = [];
  let last = Promise.resolve(), asked = null, savedOn = null, problem = null, stopped = false;

  const work = (task, input = {}) => new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./backup-worker.mjs", import.meta.url), { workerData: { dir: db.dir, task, input } });
    workers.add(worker);
    worker.once("message", ({ result, error }) => (error ? reject(new UserError(...error)) : resolve(result))).once("error", reject);
    worker.once("exit", () => { workers.delete(worker); reject(new UserError("Der Sicherungsprozess wurde vorzeitig beendet.", 503)); });
  });
  const inTurn = (task, input) => { const run = () => work(task, input); return (last = last.then(run, run)); };
  async function daily() {
    const day = new Date().toISOString().slice(0, 10);
    if (savedOn === day) return;
    try { await inTurn("daily"); savedOn = day; problem = null; } catch ({ message }) { problem = message; if (!stopped) console.error(`Die tägliche Sicherung ist fehlgeschlagen: ${message}`); }
  }

  return {
    /** `problem`: why there is no backup of today yet. */
    list: async () => ({ ...await work("list"), problem }),
    /** Something a person asked for. It waits for a backup Astwerk makes by itself, but not for another request. */
    async ask(task, input) {
      if (asked) throw new UserError("Es läuft bereits ein Sicherungsvorgang.", 409);
      asked = task;
      try { return await inTurn(task, input); } finally { asked = null; }
    },
    /** Until the earlier state is in place nothing else may read or write. */
    restoring: () => asked === "restore",
    beforeUpdate: () => inTurn("update"),
    /** One backup a day (UTC), shortly after the start and then whenever a new day has begun or the last attempt failed. */
    start({ first = 3000, every = HOUR } = {}) { timers.push(setTimeout(daily, first).unref(), setInterval(daily, every).unref()); },
    stop() {
      stopped = true;
      for (const timer of timers) clearInterval(timer);
      for (const worker of workers) worker.terminate();
    },
  };
}

export function backupRoutes(on, db, { backups }) {
  if (!backups) return;
  const ask = (task) => ({ req, body }) => {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new UserError("Sicherungsoperationen erwarten JSON.", 415);
    return backups.ask(task, body);
  };
  on("GET", "/backups", backups.list);
  on("PUT", "/backups/location", ask("move"));
  for (const task of ["create", "preview", "restore"]) on("POST", `/backups/${task}`, ask(task));
}
