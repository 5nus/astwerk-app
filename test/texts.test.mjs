import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { english } from "../src/web/lang/server.js";

test("the English interface translates server errors without rewriting user values", () => {
  assert.equal(english("Der Server lueftung.example.org wurde nicht gefunden."), "The server lueftung.example.org was not found.");
  assert.equal(english("Die Seite leitet auf eine nicht abrufbare Adresse weiter. Die Seite hat nicht rechtzeitig geantwortet."),
    "The page redirects to an address that cannot be fetched. The page did not respond in time.");
  assert.equal(english("Vor dem Update ließ sich keine Sicherung anlegen: Auf dem Datenträger ist nicht genug Platz. Astwerk läuft unverändert weiter."),
    "Could not create a backup before updating: There is not enough disk space. Astwerk will continue to run unchanged.");
  assert.equal(english("Das Bild ist mit 4000 × 2710 Pixeln zu groß für eine Vorschau."), "The image is too large to preview (4000 × 2710 pixels).");
  assert.equal(english("Der Zielordner /home/Zwei Wörter ist nicht leer."), "The destination folder /home/Zwei Wörter is not empty.");
  assert.equal(english("Die Datei Du gibt es bereits."), "The file Du already exists.");
  assert.equal(english("Projekt „Du“ angelegt"), "Created project “Du”");
  assert.equal(english("Der Dateianhang von #32 ist beschädigt (Prüfsumme stimmt nicht)."), "The attachment of #32 is damaged (checksum mismatch).");
  assert.equal(english("Eigens formulierter Hinweis"), "Eigens formulierter Hinweis");
});

test("interface catalogs include the server's literal and interpolated messages", () => {
  execFileSync(process.execPath, [fileURLToPath(new URL("../tools/texts.mjs", import.meta.url))], { stdio: "pipe" });
});
