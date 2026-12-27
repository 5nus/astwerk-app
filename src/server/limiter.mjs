// Work that costs memory or other people's servers runs a few at a time.
import { UserError } from "./errors.mjs";

/** Runs at most `parallel` tasks and lets `queue` wait, in order; more are refused. With `fair` each key waits only once, so that one account cannot fill the queue. */
export function limiter(parallel, queue, message, { status = 503, fair = false } = {}) {
  const waiting = [];
  let running = 0;
  return async (task, key) => {
    if (running < parallel) running++;
    else {
      if (waiting.length >= queue || (fair && waiting.some((next) => next.key === key))) throw new UserError(message, status);
      await new Promise((start) => waiting.push({ start, key }));
    }
    // A finished task hands its place on.
    try { return await task(); } finally { if (waiting.length) waiting.shift().start(); else running--; }
  };
}

const making = new Map();
/** Requests for something that is being made wait for it instead of making it again. */
export function once(key, make) {
  if (!making.has(key)) making.set(key, Promise.resolve().then(make).finally(() => making.delete(key)));
  return making.get(key);
}
