#!/usr/bin/env node
// node bin/companion.mjs --data DIR --project ID --provider codex|claude|ollama [--model NAME] [--models A,B] [--session|--watch]
import { parseArgs } from "node:util";
import { companion, options } from "../src/server/companion.mjs";

const text = { type: "string" }, flag = { type: "boolean" }, stop = new AbortController();
const messages = {
  options: "Bitte --provider codex, claude oder ollama angeben und --doctor oder --data ORDNER --project ID verwenden. Ollama benötigt beim Start --model NAME. --watch und --session schließen sich aus. --timeout akzeptiert 30 bis 1500 Sekunden.",
  login: "Bitte den gewählten Client mit dem Abo anmelden.", quota: "Nutzungslimit des Clients erreicht.", model: "Dieses Modell ist nicht freigegeben oder nicht lokal verfügbar. Mit --doctor prüfen.",
  permission: "KI-Schreibzugriff und die Freigabe für den gewählten Client im Projekt prüfen.", scope: "Datenordner oder Verbindung für den Projektabgleich prüfen.",
  too_large: "Der Projektabgleich ist für den Companion zu groß. Bitte den Auftrag kürzen oder weniger Skills auswählen.",
  invalid: "Ungültiges Auftragspaket oder unbrauchbare Modellantwort.", timeout: "Zeitlimit für die Anfrage erreicht.", conflict: "Auftrag oder Projektstand hat sich geändert.",
  client: "Client nicht verfügbar oder Aufruf fehlgeschlagen. Installation, Anmeldung und Modelle mit --doctor prüfen.",
};
const report = result => console.log(JSON.stringify({ ...result, message: messages[result.status] }));
for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => stop.abort());

let config;
try {
  const { values, tokens } = parseArgs({ tokens: true, options: { data: text, project: text, provider: text, model: text, models: text, timeout: text, doctor: flag, session: flag, watch: flag } });
  if (new Set(tokens.map(token => token.name)).size === tokens.length) config = options(values);
} catch { /* No argument values in diagnostics. */ }
const result = config ? await companion(config, { signal: stop.signal, report }) : { status: "options" };
report(result);
if (messages[result.status]) process.exitCode = config ? 1 : 2;
