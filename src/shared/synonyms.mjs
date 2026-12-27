// Words that usually mean the same in notes about projects and research, German
// and English together. It is a list, not an understanding: what is missing here
// is not found, and a listed word matches even where a text means something else.
import { fold, stems } from "./lexical.mjs";

const GROUPS = `
Herkunft Provenienz Ursprung provenance origin | Quelle source Beleg | Studie study Untersuchung paper | Recherche research Nachforschung | Zitat citation quote
Literatur literature Bibliografie bibliography | Erkenntnis finding insight | Wissen knowledge | Entscheidung Beschluss decision | Frage question | Antwort answer
Problem issue Schwierigkeit | Idee idea Einfall | Vorschlag proposal suggestion | Zusammenfassung summary | Begründung Grund reason rationale | Ziel goal objective
Anforderung requirement | Aufgabe task todo | Frist Deadline Termin | Kosten cost costs Aufwand | Preis price | Fortschritt progress | Meilenstein milestone
Besprechung Meeting Sitzung | Protokoll minutes | Entwurf draft | Fehler bug error Defekt | Datenbank database | Datei file Anhang attachment | Ordner folder Verzeichnis directory
Dokument document | Bild image Grafik picture Foto photo | Suche search | Sicherung Backup | Wiederherstellung restore Recovery | Auslieferung Deployment Veröffentlichung release
Schnittstelle interface API | Oberfläche UI Benutzeroberfläche | Einstellung setting settings Konfiguration configuration | Anmeldung Login Authentifizierung authentication signin
Berechtigung permission Zugriffsrecht | Freigabe approval sharing | Nutzer Benutzer Anwender user | Leistung performance Geschwindigkeit speed | Sicherheit security
Datenschutz privacy | Verschlüsselung encryption | Server host | Umsetzung Implementierung implementation | Test Prüfung | Version Fassung revision | Verlauf history Historie
Änderung change | Löschen delete Entfernen remove | Papierkorb trash | Duplikat duplicate Dublette Doppelung | Zusammenführen merge | Verknüpfung link Verbindung relation
Zusammenarbeit collaboration Kooperation | Übersicht overview Dashboard | Notiz note | Thema topic | Projekt project | KI AI | Kontext context | Sprache language
Übersetzung translation | Darstellung appearance Design Gestaltung | Handy Smartphone Mobiltelefon phone | Rechner Computer | Werkzeug tool | Anleitung Tutorial Handbuch guide manual
Beispiel example | Vergleich comparison | Auswertung Analyse analysis evaluation`.split(/[|\n]/).map((line) => line.trim().split(" ").map(fold)).filter(([word]) => word);

// Short stems collide too easily to stand for their word.
const formsOf = (word) => stems(word).filter((stem) => stem.length >= 4);
const groups = new Map();
for (const group of GROUPS) for (const word of group) for (const key of [word, ...formsOf(word)]) groups.set(key, (groups.get(key) ?? new Set()).add(group));

/** The other words listed with this one or a form of it: { words, stems }, or null. */
export function synonymsOf(word) {
  const own = new Set(stems(word)), listed = new Set([word, ...formsOf(word)].flatMap((key) => [...groups.get(key) ?? []]));
  const words = new Set([...listed].flat().filter((other) => other !== word && !stems(other).some((stem) => own.has(stem))));
  return words.size ? { words, stems: new Set([...words].flatMap(formsOf)) } : null;
}
