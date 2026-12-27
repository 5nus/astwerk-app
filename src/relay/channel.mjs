// Outbound long polls. Only a live device can receive work. A call leaves the
// queue once, even if the device, browser or relay dies during a write.
import { check, random } from "./authorization.mjs";

export function channels({ pollMs = 20_000, callMs = 30_000 } = {}) {
  const online = new Map();
  function find(device) {
    if (!online.has(device)) online.set(device, { jobs: new Map() });
    return online.get(device);
  }
  // The next HTTP request may arrive between two polls or just after pairing.
  function between(device, peer) {
    if (peer.listen || peer.jobs.size || online.get(device) !== peer) return;
    clearTimeout(peer.grace);
    peer.grace = setTimeout(() => drop(device), 1500);
  }
  function drop(device, status = 503) {
    const peer = online.get(device);
    if (!peer) return;
    clearTimeout(peer.grace);
    online.delete(device);
    peer.listen?.({ status });
    for (const job of peer.jobs.values()) job.finish({ status });
  }
  function changed(device, active) {
    if (!active) return drop(device, 401);
    // Refresh can narrow the OAuth permission even while the app is listening.
    const peer = find(device);
    peer.listen?.({ status: 200, body: { retry: true } });
    for (const job of peer.jobs.values()) job.finish({ status: 503 });
    between(device, peer);
  }
  function deliver(peer) {
    if (!peer.listen) return;
    const job = [...peer.jobs.values()].find((job) => !job.sent);
    if (!job) return;
    job.sent = true;
    peer.listen({ status: 200, body: { active: true, write: peer.write, request: job.message } });
  }
  function poll({ device, active, write }, previous, signal) {
    const peer = find(device);
    peer.listen?.({ status: 409 });
    clearTimeout(peer.grace);
    peer.write = write;
    if (previous !== active) {
      between(device, peer);
      return { status: 200, body: { active, write } };
    }
    return new Promise((resolve) => {
      const finish = (answer) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        peer.listen = null;
        between(device, peer);
        resolve(answer);
      };
      const cancel = () => drop(device);
      const timer = setTimeout(() => finish({ status: 200, body: { active, write } }), pollMs);
      signal.addEventListener("abort", cancel, { once: true });
      peer.listen = finish;
      if (active) deliver(peer);
    });
  }
  function call({ device, write }, request, signal) {
    const peer = online.get(device);
    check(peer, "device_offline", 503);
    check(peer.jobs.size < 6, "device_busy", 429);
    return new Promise((resolve) => {
      const id = random();
      const finish = (answer) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        peer.jobs.delete(id);
        between(device, peer);
        resolve(answer);
      };
      const cancel = () => finish({ status: 503 });
      const timer = setTimeout(() => finish({ status: 504 }), callMs);
      signal.addEventListener("abort", cancel, { once: true });
      peer.jobs.set(id, { message: { ...request, write, id }, finish, sent: false });
      deliver(peer);
    });
  }
  function expecting(device) {
    const peer = online.get(device);
    return !!peer && [...peer.jobs.values()].some((job) => job.sent);
  }
  function reply({ device }, { id, status, text, stream }) {
    const job = online.get(device)?.jobs.get(id);
    check(job?.sent, "unknown_request", 404);
    check([200, 202, 400, 403, 405, 406, 413, 415, 500].includes(status) && typeof text === "string");
    job.finish({ status, text, stream: stream === true });
    return { status: 204 };
  }
  return { changed, poll, call, expecting, reply, close() { for (const device of online.keys()) drop(device); } };
}
