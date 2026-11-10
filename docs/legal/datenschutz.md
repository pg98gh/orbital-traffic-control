# ENTWURF – Datenschutzerklärung (von einem Menschen zu prüfen)

> Entwurf auf Basis der technischen Umsetzung. Rechtliche Prüfung (DSGVO, österreichisches DSG) ausstehend.

## Verantwortlicher
[Name, Anschrift, Kontakt – wie Impressum]

## Grundsatz
Orbital Traffic Control verarbeitet keine personenbezogenen Daten auf dem Server. Es gibt keine Nutzerkonten, keine
Cookies, kein Tracking und keine Analyse- oder Werbedienste. Es werden keine Inhalte von Drittanbietern nachgeladen.

## Server-Zugriffe
Beim Aufruf der Anwendung verarbeitet der Server technisch notwendig die IP-Adresse, um die Verbindung herzustellen,
sowie kurzzeitig im Arbeitsspeicher für die Missbrauchsbegrenzung (Rate-Limit). IP-Adressen, User-Agents und
Anfrageparameter werden **nicht gespeichert und nicht protokolliert**. Es werden nur aggregierte Zähler ohne Personenbezug
erfasst (z. B. Anzahl der Anfragen pro Route). Rechtsgrundlage: Art. 6 Abs. 1 lit. f DSGVO (sicherer Betrieb).
Hosting: [Anbieter, z. B. Amazon Web Services EMEA SARL, Region eu-central-1; Auftragsverarbeitungsvertrag prüfen].

## Standort für Überflug-Vorhersagen
Der Standort wird nur nach ausdrücklichem Klick über die Geolocation-Funktion des Browsers ermittelt oder manuell aus
einer mitgelieferten Städteliste gewählt. Die Berechnung erfolgt ausschließlich im Browser; der Standort wird **nie an
den Server oder Dritte übertragen**. Auf Wunsch (Opt-in) wird er im lokalen Speicher des Browsers abgelegt und kann
jederzeit über „Gespeicherte Daten löschen“ entfernt werden.

## Lokale Speicherung im Browser
Einstellungen (Sprache, Einheiten, Qualität) und der zuletzt geladene Bahndaten-Snapshot werden im Browser
(localStorage, Cache Storage/Service Worker) gespeichert, um die Anwendung offline nutzbar zu machen. Diese Daten
verlassen das Gerät nicht.

## Benachrichtigungen
Benachrichtigungen werden nur nach Zustimmung im Browser angezeigt und lokal geplant; es gibt keinen Push-Server.

## Betroffenenrechte
[Auskunft, Berichtigung, Löschung, Einschränkung, Widerspruch, Beschwerde bei der Datenschutzbehörde (dsb.gv.at)]
