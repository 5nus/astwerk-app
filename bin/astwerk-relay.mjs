// Bind only on loopback. A separate HTTPS endpoint must preserve Host.
import { listenRelay } from "../src/relay/server.mjs";

const { ASTWERK_RELAY_URL: origin, ASTWERK_RELAY_DB: file, ASTWERK_RELAY_PORT: port = "4380" } = process.env;
process.umask(0o077);
const relay = await listenRelay({ origin, file, port: Number(port) });
console.log(`Astwerk · ${relay.base} → ${origin}/mcp`);
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => relay.close());
