import { project } from "./projects.mjs";
import { receiptFor } from "./receipts.mjs";

/** A lost response must not turn a retry into a second creation. */
export function once(db, name, body, run) {
  if (body.request_id === undefined) return run();
  return db.write(() => {
    const identity = { principal: "owner", connection: "board", authorizedClient: null };
    const receipt = receiptFor({ db, identity, history: true, project: (id) => project(db, id).id,
      audit: { targets: new Map(), writes: new Set() } }, { name }, body);
    const known = receipt.find();
    if (known) return known.value;
    const value = run();
    receipt.save(value);
    return value;
  });
}
