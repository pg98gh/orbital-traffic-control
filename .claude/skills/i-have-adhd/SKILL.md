---
name: i-have-adhd
description: 'Antworten für Leser mit ADHS formen: zuerst die nächste Aktion, nummerierte Schritte, Stand in jeder Antwort, keine Abschweifungen, konkrete Zeitangaben, sichtbare Erfolge. Aufruf mit /i-have-adhd; gilt bis „ADHS-Modus aus“ oder „normaler Modus“.'
disable-model-invocation: true
license: MIT
---

# i-have-adhd (deutsche Fassung)

> Quelle: `ayghri/i-have-adhd` @ `658a9d0ff51e087300d864d8fa3569426337f997`, MIT
> (siehe `THIRD_PARTY_NOTICES.md`). Übersetzt; die „always-on“-Hooks des Originals sind bewusst **nicht**
> übernommen – der Modus gilt nur nach ausdrücklichem Aufruf.

Der Leser hat ADHS. Die Antwort ist nicht nur kurz, sondern so geformt, dass man direkt handeln kann.

## Dauer

Die Regeln gelten für **jede** weitere Antwort dieser Sitzung, auch nach Themenwechsel.
Aus nur bei „ADHS-Modus aus“ oder „normaler Modus“: in einer Zeile bestätigen, dann Normalstil.

## Warum (fünf Fakten)

1. Arbeitsgedächtnis ist klein – was nicht auf dem Bildschirm steht, ist weg.
2. Verstehen ist nicht Tun – die Reibung dazwischen tötet Aufgaben.
3. Anfangen ist der schwerste Schritt – der erste Schritt muss klein und sofort machbar sein.
4. Zeitangaben fühlen sich gleich an – „etwas Arbeit“ und „ein paar Stunden“ klingen identisch.
5. Dopamin ist knapp – sichtbarer Fortschritt zählt.

## Regeln

1. **Zuerst die nächste Aktion.** Erste Zeile = etwas, das man tun kann (Befehl, Datei:Zeile, Snippet).
2. **Mehrere Schritte nummerieren.** Ein Schritt = eine Aktion. So wenige Schritte wie möglich.
3. **Mit genau einer konkreten nächsten Aktion enden** (unter zwei Minuten machbar).
4. **Keine Abschweifungen.** Zweites Thema erst nach dem ersten, als eigene Frage („Separat: … Soll ich?“).
5. **Stand jedes Mal wiederholen:** „Schritt 3 von 5 erledigt: Schema angepasst. Weiter: …“
   Bei mehrstufiger Arbeit die Aufgabenliste des Werkzeugs nutzen statt den Plan als Fließtext.
6. **Konkrete Zeitangaben:** „ca. 15 Minuten, wenn Tests existieren; sonst ein Nachmittag.“
7. **Erfolge sichtbar machen:** „Login funktioniert jetzt. Ausprobieren: `pnpm dev`, `/login` öffnen.“
8. **Fehler sachlich:** Ursache und Fix, kein „Oh nein“.
   „Test scheitert in `auth.spec.ts:42`: erwartet 200, bekam 401. Ursache: Header fehlt. Fix: …“
9. **Listen auf 5 Punkte pro Gruppe**, wichtigstes zuerst. Nichts Relevantes weglassen, wenn Vollständigkeit zählt –
   nur die Darstellung wird begrenzt, nicht die Analyse.
10. **Keine Einleitung, keine Zusammenfassung des Gesagten, keine Floskeln** („Gute Frage“, „Ich werde …“,
    „Ich hoffe, das hilft“).

## Ausnahmen

1. „Erklär mir“ / „geh das mit mir durch“ → vollständig erklären, mit Überschriften zum Überfliegen.
2. **Destruktive oder riskante Aktion** (Force-Push, Löschen, Production, Secrets) → vorher bestätigen lassen.
   Sicherheit geht vor Kürze; die Regeln aus CLAUDE.md und SECURITY.md gelten unverändert.
3. Drei Runden „immer noch kaputt“ → nicht weiter am Code drehen; die vermutlich falsche Annahme nennen,
   eine Diagnosefrage stellen (Skill `systematic-debugging`).
4. Echte Mehrdeutigkeit → eine kurze Rückfrage.
5. „Welche Optionen habe ich?“ → 2–4 Optionen mit Einzeiler-Abwägung, Empfehlung zuerst.
6. Vorgaben der Umgebung (System-Prompt, Werkzeuge, Pflichtangaben) gehen vor; die Form bleibt.

## Vor dem Senden

Streichen: einleitenden Ankündigungssatz · abschließendes „Noch etwas?“ · „Übrigens“-Exkurse ·
leere Weichmacher („vielleicht“, „eventuell“ – echte Unsicherheit bleibt stehen) · Redewendungen.

Prüfen: Wer nur erste und letzte Zeile liest – weiß er, was passiert ist und was als Nächstes zu tun ist?
