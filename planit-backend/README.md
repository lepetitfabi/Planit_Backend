# Planit – Backend

REST-API (Node.js, Express 5, TypeScript, Prisma, MySQL). Stand: **Etappe 7 (final)** – Auth, Events, Personen, Einladungen, Dashboard, Schichtplan (Kategorien, Raster, Plätze, Status), Benachrichtigungen.

## Voraussetzungen
- Node.js ≥ 20
- Eine lokal installierte **MySQL 8** (alternativ MariaDB 10.x, z. B. aus XAMPP). Kein Docker nötig.

## 1. Datenbank einrichten (einmalig)

Datenbank und Benutzer anlegen, entweder per Kommandozeile …
```bash
mysql -u root -p < setup-db.sql
```
… oder den Inhalt von `setup-db.sql` in MySQL Workbench, phpMyAdmin oder HeidiSQL ausführen.
Das Skript legt die Datenbank `planit` und den Benutzer `planit` (Passwort `planit`) an. Es vergibt globale Rechte, weil Prisma für Migrationen kurz eine Shadow-Datenbank erstellt. **Nur für die lokale Entwicklung.**

Eigene Zugangsdaten (anderer Benutzer, Port, Passwort)? Dann nur `DATABASE_URL` in der `.env` anpassen:
`mysql://BENUTZER:PASSWORT@localhost:3306/planit`

## 2. Backend starten

```bash
cd planit-backend
cp .env.example .env              # Windows: copy .env.example .env
npm install
npm run db:migrate -- --name init # legt alle Tabellen an (erzeugt prisma/migrations/)
npm run db:seed                   # Testdaten
npm run dev                       # http://localhost:3000
```

Hast du schon früher migriert, vergib für Neuerungen einen neuen Namen, z. B. `npm run db:migrate -- --name event_zeitraum` (neu: Beginn, Ende, Ort und Beschreibung am Event).

**Wichtig für bestehende Daten:** Der Seed legt Zeitraum und Beispiel-Schichtplan nur an, wenn sie noch fehlen. Aus der vorigen Version existiert dort noch eine eigene Kategorie „Leitung“. Die Schichtleitung ist jetzt Teil jeder Kategorie. Am einfachsten: `npm run db:reset` (löscht alle Daten, migriert neu, seedet). Alternativ in der App unter „Plan bearbeiten“ die Kategorie „Leitung“ löschen und im „Festival am Waldrand“ in der Event-Info den Zeitraum setzen.

- API: `http://localhost:3000/api/v1`
- Doku (Swagger UI): `http://localhost:3000/api/docs`
- OpenAPI als JSON (für Client-Generatoren): `http://localhost:3000/api/openapi.json`

Seed-Logins (Passwort jeweils `planit123`):
| User | Rolle |
|---|---|
| `yony@example.com` | Admin in allen 4 Events |
| `nils@example.com`, `elias@example.com`, `oskar@example.com` | Helfer im „Festival am Waldrand“ |

Zusätzlich gibt es im „Festival am Waldrand“ zwei verwaltete Personen ohne Account (**Anna Keller**, **Ben Fischer**), den Eventzeitraum Sa 12.12.2026 07:00 bis So 13.12.2026 22:00 mit Ort und einen Beispiel-Schichtplan: Einlass (08:00–12:00, 1 h, je 1 Schichtleitung + 4 Helfer = 20 Plätze), Awareness (ohne Schichtleitung, 4 Helfer), Bar (Sa und So, je 1 Schichtleitung + 4 Helfer). Beispielzustände: Nils (Schichtleitung Bar) und Elias bestätigt, Oskar angefragt, Yony Schichtleitung Einlass, Elias von einem Admin für Einlass angefragt.

## Struktur
```
src/
  config/env.ts            Umgebungsvariablen (zod-validiert)
  common/                  Fehlerbehandlung, Auth-Middleware, Rechteprüfung (rbac), Rate-Limit, Prisma-Client
  modules/registry.ts      Liste aller Module (dashboard, schichtplan, später kasse, fahrten …)
  modules/core/            Auth, Events, Mitglieder, Personen, Einladungen, Benachrichtigungen (gemeinsame Basis)
  modules/dashboard/       Dashboard, Badge-Zähler, Benachrichtigungs-Routen
  modules/schichtplan/     Kategorien, Raster-Generator, Blöcke, Plätze mit Statusmaschine, Gesamtplan
  modules/core/merge-hooks.ts   Haken, über die spätere Module beim Zusammenführen von Personen ihre Daten verschieben
prisma/schema.prisma       Datenmodell
openapi.yaml               API-Beschreibung
setup-db.sql               Einmalige Einrichtung der lokalen Datenbank
```

## Wie Einladungen funktionieren
- **Event-Link** (`type=event`): mehrfach nutzbar, Ablaufdatum, widerrufbar. Wer ihn annimmt, wird Helfer im Event und bekommt automatisch eine eigene Person. Ist er schon Mitglied, passiert nichts (`already_member`).
- **Personen-Link** (`type=person`): einmalig, Ablaufdatum, widerrufbar, gehört zu einer verwalteten Person. Nach dem Annehmen ist der Account mit dieser Person verknüpft (`linked`); alle Schichten und Anfragen dieser Person gehören ab dann zum Account. Hatte sich der User schon selbst eingetragen, wird seine eigene Person in die verwaltete **zusammengeführt** (`merged`). Gibt es dabei Konflikte (später z. B. überlappende Schichten), bricht alles ab (`MERGE_CONFLICTS`) und der Link bleibt unbenutzt.
- Pro Person gibt es höchstens einen aktiven Link; ein neuer widerruft den alten.
- **Token-Sicherheit:** 32 Byte Zufall, in der Datenbank nur als SHA-256-Hash. Das Klartext-Token (und die URL) gibt es **nur in der Antwort beim Erstellen**. Danach lässt sich der Link nicht erneut anzeigen, nur ein neuer erzeugen. Die öffentlichen Routen sind rate-limitiert.
- **Fehlercodes:** `INVITE_NOT_FOUND` (404), `INVITE_EXPIRED` / `INVITE_REVOKED` / `INVITE_USED` (410), `PERSON_ALREADY_LINKED` (409), `MERGE_BOTH_ACCOUNTS` / `MERGE_CONFLICTS` (409).
- **Manuell zuordnen:** Ist ein User über den Event-Link beigetreten, kann der Admin ihn einer verwalteten Person zuordnen: `POST /events/{id}/persons/{verwalteterPersonId}/merge` mit `sourcePersonId` = Person des Users.

## Testanleitung Etappe 1 (curl)

```bash
API=http://localhost:3000/api/v1

curl $API/health

# Login als Seed-Admin, Token merken
LOGIN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"yony@example.com","password":"planit123"}')
TOKEN=$(echo $LOGIN | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
REFRESH=$(echo $LOGIN | node -pe 'JSON.parse(require("fs").readFileSync(0)).refreshToken')

curl -s $API/events -H "Authorization: Bearer $TOKEN"                       # eigene Events
curl -s $API/events/1 -H "Authorization: Bearer $TOKEN"                     # Details
curl -s $API/events/1/members -H "Authorization: Bearer $TOKEN"             # Mitglieder

# Helfer darf kein Event ändern → 403; fremdes Event → 404
HTOKEN=$(curl -s -X POST $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"elias@example.com","password":"planit123"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -i -X PATCH $API/events/1 -H "Authorization: Bearer $HTOKEN" -H 'Content-Type: application/json' -d '{"name":"X"}'
curl -i $API/events/2 -H "Authorization: Bearer $HTOKEN"

# Refresh rotiert: das alte Token ist danach ungültig (zweiter Aufruf → 401 REFRESH_REUSED)
curl -s -X POST $API/auth/refresh -H 'Content-Type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}"
curl -i -X POST $API/auth/refresh -H 'Content-Type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}"
```

## Testanleitung Etappe 2 (curl)

Voraussetzung: `API`, `TOKEN` (Admin Yony) und `HTOKEN` (Helfer Elias) wie oben gesetzt, Event „Festival am Waldrand“ hat die ID 1.

```bash
# 1) Personen ansehen (Admin sieht Rolle und aktive Links, Helfer nur Namen)
curl -s $API/events/1/persons -H "Authorization: Bearer $TOKEN"
curl -s $API/events/1/persons -H "Authorization: Bearer $HTOKEN"

# 2) Neue verwaltete Person anlegen (nur Admin; Helfer bekommt 403)
curl -s -X POST $API/events/1/persons -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"displayName":"Clara Weiss"}'

# 3) Personenbezogenen Link für Anna Keller erzeugen (Person-ID aus Schritt 1 einsetzen, z. B. 5)
INV=$(curl -s -X POST $API/events/1/invitations -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"type":"person","personId":5,"expiresInDays":7}')
echo $INV
PTOKEN=$(echo $INV | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')

# 4) Vorschau ohne Login (zeigt Eventname und Personenname)
curl -s $API/invitations/$PTOKEN

# 5) Neuen Account registrieren und den Link annehmen → outcome "linked"
NEW=$(curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"anna@example.com","password":"geheim1234","displayName":"Anna K."}')
ATOKEN=$(echo $NEW | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -s -X POST $API/invitations/$PTOKEN/accept -H "Authorization: Bearer $ATOKEN"

# 6) Link erneut benutzen → 410 INVITE_USED; Person-Liste zeigt Anna jetzt mit Account
curl -i -X POST $API/invitations/$PTOKEN/accept -H "Authorization: Bearer $ATOKEN"
curl -s $API/events/1/persons -H "Authorization: Bearer $TOKEN"

# 7) Event-Link erzeugen, mit einem zweiten neuen Account annehmen → "joined", nochmal → "already_member"
EINV=$(curl -s -X POST $API/events/1/invitations -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"type":"event"}')
ETOKEN=$(echo $EINV | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
NEW2=$(curl -s -X POST $API/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"ben@example.com","password":"geheim1234","displayName":"Ben F."}')
BTOKEN=$(echo $NEW2 | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
curl -s -X POST $API/invitations/$ETOKEN/accept -H "Authorization: Bearer $BTOKEN"
curl -s -X POST $API/invitations/$ETOKEN/accept -H "Authorization: Bearer $BTOKEN"

# 8) Admin ordnet "Ben F." (neue Person) der verwalteten Person "Ben Fischer" zu → Merge
#    (IDs aus der Personenliste: Ziel = Ben Fischer, Quelle = Ben F.)
curl -s -X POST $API/events/1/persons/<ZIEL_ID>/merge -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"sourcePersonId": <QUELLE_ID>}'

# 9) Widerrufen: Link erzeugen, widerrufen, Vorschau → 410 INVITE_REVOKED
curl -s $API/events/1/invitations -H "Authorization: Bearer $TOKEN"          # Liste mit Status, ohne Token
curl -i -X DELETE $API/events/1/invitations/<ID> -H "Authorization: Bearer $TOKEN"

# 10) Person mit Account löschen → 409 PERSON_HAS_ACCOUNT; verwaltete Person löschen → 204
```

## Schichtplan: Regeln
- **Eventzeitraum:** Ein Event hat Beginn, Ende (nur gemeinsam), Ort und Beschreibung; Admins ändern sie per `PATCH /events/{id}`. Raster und Blöcke müssen im Zeitraum liegen (`OUTSIDE_EVENT_PERIOD`, 400). Beim Verkürzen des Zeitraums prüft das System, dass keine Schichten herausfallen (`EVENT_PERIOD_CONFLICT`, 409). Ohne gesetzten Zeitraum gibt es keine Einschränkung; die App verlangt ihn aber vor dem Erstellen von Schichten.
- **Schichtleitung:** Sie gehört zu jeder Schicht (`leadSeats`, zählt zu `seatsPerBlock`), z. B. Schichtleitung Bar. Es gibt keine eigene Kategorie „Leitung“.
- **Raster:** Beginn, Ende, Schichtdauer (Min), Plätze pro Block inkl. Schichtleitung. Der Zeitraum muss sich ohne Rest teilen lassen (08:00–12:00, 60 Min, 5 Helfer ⇒ 4 × 5 = 20 Plätze). Eine Kategorie kann mehrere, auch versetzte Raster haben. Blöcke lassen sich einzeln ändern (Zeit, Plätze, Leitung) oder löschen.
- **Status eines Platzes:** `free`, `requested_by_helper` (gelb), `requested_by_admin`, `confirmed` (grün). Übergänge laufen zentral in `slots.service.ts`, mit Transaktion, Zeilensperre auf der Person und Versionsprüfung (`SLOT_CHANGED`, wenn zwei gleichzeitig ändern).
- **Doppelbelegung:** Das System lehnt überlappende Schichten derselben Person ab (`SHIFT_OVERLAP`, `details.conflicts`). Helfer können sie nie erzwingen. Admins schicken nach Rückfrage `allowOverlap: true`.
- **Benachrichtigungen:** Jede Statusänderung erzeugt In-App-Benachrichtigungen (Helfer-Anfrage → alle Admins; Bestätigung, Ablehnung, Anfrage, direkte Eintragung → Helfer; Austragen durch Admin → Helfer **zwingend**; Zurückziehen und Annahme/Ablehnung → Admins; geänderte oder gelöschte Schichten → betroffene Helfer). Push hängt später am `notify()`-Dispatcher.
- **Stellvertretung:** Admins dürfen für Personen **ohne Account** Admin-Anfragen annehmen oder ablehnen (Sicht im Dashboard). Das erweitert die ursprüngliche Rechte-Matrix, sonst könnte niemand für diese Personen antworten.
- **Verwalten:** Kategorie, Raster und Blöcke mit belegten Plätzen löschen nur mit `?confirm=true` (sonst `409` mit Zahlen); betroffene Helfer werden informiert. Die Platzanzahl lässt sich nur um freie Plätze verringern (`BLOCK_SEATS_OCCUPIED`).
- **Zusammenführen von Personen:** Schichtplätze und Benachrichtigungen wandern mit (Merge-Hooks). Überlappen sich Schichten beider Personen, bricht der Merge mit `MERGE_CONFLICTS` ab.

## Testanleitung Etappe 3–7 (curl)

Voraussetzung: `API`, `TOKEN` (Admin Yony) und `HTOKEN` (Helfer Elias) wie oben, Seed ausgeführt, Event-ID 1.

```bash
H="Authorization: Bearer $TOKEN"; J='Content-Type: application/json'; HH="Authorization: Bearer $HTOKEN"

# Gesamtplan lesen (alle Mitglieder) und Dashboard
curl -s $API/events/1/schichtplan/plan -H "$HH"
curl -s $API/events/1/dashboard -H "$HH"
curl -s $API/events/1/dashboard/badge -H "$H"          # offene Helfer-Anfragen (Oskar) + Anfragen an Yony

# Event-Info bearbeiten (nur Admin): Zeitraum, Ort, Beschreibung
curl -s -X PATCH $API/events/1 -H "$H" -H "$J" \
  -d '{"startAt":"2026-12-12T07:00:00+01:00","endAt":"2026-12-13T22:00:00+01:00","location":"Festplatz am Waldrand"}'
# Ende vor Beginn oder nur eines von beiden → 400; Zeitraum, der vorhandene Schichten ausschließt → 409 EVENT_PERIOD_CONFLICT

# Kategorie und Raster anlegen (nur Admin; Helfer → 403)
curl -s -X POST $API/events/1/schichtplan/categories -H "$H" -H "$J" -d '{"name":"Sicherheit"}'
curl -s -X POST $API/events/1/schichtplan/categories/<KATEGORIE_ID>/grids -H "$H" -H "$J" \
  -d '{"startAt":"2026-12-12T08:00:00+01:00","endAt":"2026-12-12T12:00:00+01:00","slotMinutes":60,"seatsPerBlock":5,"leadSeats":1}'
# → {"blocks":4,"slots":20}; Zeitraum ohne Rest-Teilung (z. B. slotMinutes 70) → 400 VALIDATION_ERROR
# Raster außerhalb des Eventzeitraums (z. B. am 20.12.2026) → 400 OUTSIDE_EVENT_PERIOD

# Helfer trägt sich in einen freien Platz ein → angefragt, Admins bekommen eine Benachrichtigung
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/request -H "$HH"
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/request -H "$HH"    # nochmal → 409 SLOT_TAKEN
# Zweiter, zeitlich überlappender Platz für denselben Helfer → 409 SHIFT_OVERLAP

# Admin bestätigt / lehnt ab
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/approve -H "$H" -H "$J" -d '{}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/reject  -H "$H"

# Admin trägt direkt ein / fragt an / trägt aus (Helfer wird jeweils informiert)
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/assign -H "$H" -H "$J" -d '{"personId":<PERSON_ID>,"mode":"confirm"}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/assign -H "$H" -H "$J" -d '{"personId":<PERSON_ID>,"mode":"request"}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/unassign -H "$H"
# Doppelbelegung als Admin: erst 409 SHIFT_OVERLAP, dann mit "allowOverlap":true erzwingen

# Helfer nimmt eine Admin-Anfrage an / lehnt ab / zieht zurück
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/accept   -H "$HH" -H "$J" -d '{}'
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/decline  -H "$HH"
curl -s -X POST $API/events/1/schichtplan/slots/<SLOT_ID>/withdraw -H "$HH"

# Benachrichtigungen
curl -s $API/events/1/notifications -H "$HH"
curl -i -X POST $API/events/1/notifications/read-all -H "$HH"

# Blöcke ändern/löschen, Kategorie mit Schichten löschen (erst 409 CATEGORY_HAS_SHIFTS, dann confirm=true)
curl -i -X PATCH  $API/events/1/schichtplan/blocks/<BLOCK_ID> -H "$H" -H "$J" -d '{"seatCount":6,"leadSeats":2}'
curl -i -X DELETE "$API/events/1/schichtplan/categories/<KATEGORIE_ID>"
curl -i -X DELETE "$API/events/1/schichtplan/categories/<KATEGORIE_ID>?confirm=true"
```

## Bekannte Grenzen
- **Nicht umgesetzt (laut Prompt später):** Schichttausch zwischen Helfern, Push-Benachrichtigungen (Architektur ist vorbereitet).
- **Ungetestet:** Es gibt noch keine automatisierten Tests. Die Testanleitungen sind der Abnahmeweg.
- Ändert ein Admin die Zeit eines Blocks, werden Betroffene informiert, aber neue Überschneidungen mit anderen Schichten dieser Personen werden dabei nicht neu geprüft.
- Zeiten werden als UTC gespeichert; das Frontend rechnet mit der Zeitzone des Browsers (für Deutschland passend).

## Hinweise
- Alle Fehler haben das Format `{ "code": "...", "message": "...", "details": ... }`.
- Rechte werden ausschließlich im Backend geprüft (`loadMembership`, `requireAdmin`, später `requireModule`).
- Datenbank komplett zurücksetzen: `npm run db:reset` (löscht alle Daten, migriert neu, seedet).
