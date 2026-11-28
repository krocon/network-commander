# Prompt 008: Network Monitoring – Zabbix JSON-RPC Client, Keychain, Server, Hosts & SNMP

> Start in neuer Sitzung: „Lies `prompts/000-arbeitsweise.md` und führe `prompts/008-monitoring-zabbix-verbindung-hosts.md` aus.“
> Phase 5a aus `prompts/000-network-commander-prompt.md` (Abschnitt 6, 11, 14, 15, 20).
> Voraussetzung: Phase 1 (Grundgerüst) ist umgesetzt.
> **Phase 1 ist ein Spike / Design-Dokument mit Halt 🛑** (`reqwest` + TLS, `keyring` OS-Schlüsselbund, Zabbix-API-Versionen).
> Nach Abschluss: Prompt und `008-monitoring-zabbix-verbindung-hosts.design.md` nach `prompts/done/` verschieben.

## Ziel

Network Commander bindet einen oder mehrere **Zabbix-Server** über die **Zabbix JSON-RPC API** an – sauber als Client,
ohne Zabbix nachzubauen. Zugangsdaten (API-Tokens / Passwörter) liegen ausschließlich im Betriebssystem-Schlüsselbund.
Das Modul zeigt alle überwachten Geräte (Router, Switches, Firewalls, Access Points, Server, Interfaces), deren
SNMP-Interfaces (v1, v2c, v3), Hostgruppen, Templates, Netzwerksegmente, automatische Discovery-Regeln sowie aktuelle
Metriken (CPU, RAM, Disk, Network In/Out, Interface Utilization, Packet Errors/Loss, Latency, Uptime, Availability,
Temperature). Gleichzeitig ersetzt dies den Phase-5-Hinweis für Zabbix in `Tools & Integrations`.

## Entscheidungen

| Thema | Entscheidung / Empfehlung | Warum |
|---|---|---|
| HTTP-Client | `reqwest` in Rust mit `rustls-tls` (kein OpenSSL-Systemabhängigkeitsproblem auf macOS/Windows/Linux) | Alle Netzwerkzugriffe auf Zabbix laufen aus Rust, nie aus dem Angular-Webview; die strikte CSP (`connect-src 'self' ipc:`) bleibt unangetastet! |
| Geheimnisse | OS-Schlüsselbund über `keyring` (macOS Keychain, Windows Credential Manager, Linux Secret Service); nie in SQLite, Settings, Logs oder Fehlermeldungen | Abschnitt 6, 15 & 20 verlangen zwingend OS-Keychain für API-Tokens. |
| Zabbix-Versionen | `apiinfo.version` beim Verbindungstest abfragen; Auth ab Zabbix 6.4/7.0 über `Authorization: Bearer <token>`, für ältere Server (6.0) kompatibel über JSON-RPC-`auth` | Unterstützt sowohl aktuelle Zabbix-7.x-Installationen als auch verbreitete 6.0-LTS-Server. |
| TLS-Sicherheit | System-CA-Prüfung standardmäßig an; selbstsignierte Zertifikate in lokalen Lab-Netzen nur mit expliziter Pro-Server-Option und dauerhaftem Warnhinweis | Abschnitt 15: niemals still TLS-Prüfung abschalten. |

## Phase 1: Spike & Design, dann anhalten 🛑

In `prompts/008-monitoring-zabbix-verbindung-hosts.design.md` klären und belegen:

1. **`keyring` Crate & Plattformverhalten:** Service-Name (`io.github.krocon.networkcommander`), Verhalten auf macOS
   Keychain, Windows Credential Manager, Linux (Secret Service / fehlender Keyring-Daemon → klare Fehlermeldung statt
   Klartext-Fallback). Binärgrößen-Delta von `reqwest` (`rustls-tls`) + `keyring`.
2. **Zabbix-API-Mapping:** Welche JSON-RPC-Methoden (`apiinfo.version`, `user.login`, `host.get`, `hostgroup.get`,
   `template.get`, `item.get`, `drule.get`/`dhost.get`) werden mit welchen Feldern aufgerufen, und wie werden Zabbix-Items
   (Keys wie `system.cpu.util`, `vm.memory.pused`, `net.if.in[*]`, `icmppingsec`, `icmppingloss`, `sensor.temp.*`)
   zuverlässig auf die 12 Monitoring-Kennzahlen aus Abschnitt 6 abgebildet (ohne kaputte Annahmen bei abweichenden
   Templates)?
3. **Verträge:** Rust-DTOs, Fehlercodes (`AuthFailed`, `NetworkError`, `TlsError`, `KeychainError`), Commands.

**Danach anhalten und Design freigeben lassen.**

## Backend (nach Freigabe)

1. **Keychain-Abstraktion (`services/secrets.rs`, frei von Tauri):**
   - `trait SecretStore { fn set(&self, key: &str, value: &str) -> AppResult<()>; fn get(&self, key: &str) -> AppResult<Option<String>>; fn delete(&self, key: &str) -> AppResult<()>; }`
   - Produktiv: `KeyringSecretStore` (`keyring`); Tests: `MemorySecretStore`.
   - Geheimnisse niemals in `Debug`-Ausgaben, `log::*` oder `AppError::message` ausgeben (Zeroize / eigene `Debug`-Impl).
2. **SQLite-Migration (`storage_service.rs`, nächste `user_version`):**
   - `zabbix_servers` (`id`, `name`, `url`, `api_endpoint`, `auth_mode` (`token` | `credentials`), `username` (optional),
     `allow_insecure_tls`, `enabled`, `last_status`, `last_version`, `last_checked_at`, `last_error`, `created_at`,
     `updated_at`) – **keine Spalte für Token oder Passwort!**
   - `zabbix_host_cache` (optionaler leichtgewichtiger Metadaten-Cache für Phase 6 Topology: `server_id`, `hostid`,
     `name`, `ip`, `dns`, `status`, `available`, `device_type`, `groups_json`, `snmp_json`, `synced_at`).
3. **Zabbix JSON-RPC Client (`services/zabbix_service.rs`, frei von Tauri):**
   - URL-Validierung (`https://` oder `http://`, keine privaten Credentials in der URL, Timeout 15 s).
   - **Verbindungstest:** `apiinfo.version` + Authentifizierung prüfen (Token-Validierung über leichtgewichtigen Call wie
     `host.get` mit `limit: 1`; bei Benutzername/Passwort `user.login` mit sauberem Session-Token im Speicher + `user.logout`
     beim Trennen).
   - **Host- & Discovery-Abruf:**
     - `zabbix_hosts(server_id, filter)`: Hosts mit Interfaces (Agent, **SNMP v1 / v2c / v3** inkl. Version, Community-Maskierung,
       SNMPv3 Security Level / Auth- & Priv-Protokoll – ohne Geheimnisse anzuzeigen!), Hostgruppen, zugewiesenen
       Monitoring Templates, Inventar-/Gerätetyp-Klassifizierung (Router, Switch, Firewall, WLAN AP, Server, Netzwerkgerät),
       Verfügbarkeit (`available`, `snmp_available`), Netzwerksegment (aus Interface-IP).
     - `zabbix_host_metrics(server_id, host_id)`: Aktuelle Werte der 12 Kennzahlen aus Abschnitt 6 (`CPU Usage`,
       `RAM Usage`, `Disk Usage`, `Network In`, `Network Out`, `Interface Utilization`, `Packet Errors`, `Packet Loss`,
       `Latency`, `Uptime`, `Availability`, `Temperature` sofern vorhanden – nicht verfügbare Werte ehrlich als `null`).
     - `zabbix_discovery(server_id)`: Hostgruppen, Templates, konfigurierte automatische Discovery-Regeln (`drule.get`)
       und erkannte Discovery-Hosts (`dhost.get`), Netzwerksegmente.
4. **Commands (`commands/monitoring.rs`):**
   - `zabbix_servers_list`, `zabbix_server_save(config, secret)`, `zabbix_server_delete(id)` (löscht auch Keychain-Eintrag),
     `zabbix_server_test(id) -> ZabbixConnectionStatus`
   - `zabbix_hosts(server_id, group_id?)`, `zabbix_host_metrics(server_id, host_id)`, `zabbix_discovery(server_id)`
   - `EventLog`: `zabbix_connected`, `zabbix_disconnected`, `zabbix_error`.

## Sicherheit und Berechtigungen

- **Zugangsdaten nur im OS-Schlüsselbund:** Per Code-Suche und Test belegen, dass weder SQLite noch `settings`,
  Logs, Fehlermeldungen oder Frontend-State Tokens nach dem Speichern im Klartext persistieren.
- **SNMP v3 / v2c:** SNMP-Community-Strings und SNMPv3-Passphrases aus Zabbix werden in der Oberfläche standardmäßig
  maskiert angezeigt und nicht im Cache persistiert.
- **Kein Aufweichen der Webview-CSP:** Alle HTTP(S)-Anfragen gehen ausschließlich über Rust (`reqwest`).

## Frontend (nach Freigabe)

1. **`Tools & Integrations` aktualisieren (`features/integrations/integrations.page.ts`):**
   - Die bisherige Phase-5-Platzhalterkarte durch echte **Zabbix-Server-Verwaltung** ersetzen: Liste konfigurierter
     Server, Verbindungsstatus (`online` / `offline` / `warning`), Zabbix-Version, Button „Verbindung testen“,
     Server hinzufügen / bearbeiten / entfernen (Dialog mit URL, Endpoint-Standard `/api_jsonrpc.php`, Auth-Modus
     API-Token oder Benutzer/Passwort, optionaler TLS-Warn-Schalter).
   - Dashboard-Kachel „Zabbix API“ zeigt echten Status (Anzahl verbundener Server / Version).
2. **Store & Seite `features/monitoring/` (`monitoring.store.ts`, `monitoring.page.ts`):**
   - Server-Umschalter oben (wenn mehrere Zabbix-Server konfiguriert sind); ist kein Server eingerichtet, klare
     Startkarte mit Direktlink zum Einrichten.
   - **Tab „Hosts & Geräte“:** Filter nach Gerätetyp (Router, Switch, Firewall, WLAN AP, Server, Netzwerkgerät),
     Hostgruppe, Netzwerksegment, Verfügbarkeit; `app-data-table` mit Status-Badge, IP, Gerätetyp, SNMP-Version
     (`v1`/`v2c`/`v3`), Templates, Verfügbarkeit.
   - **Host-Detailpanel:** Alle aktuellen Monitoring-Daten (CPU, RAM, Disk, Network In/Out, Interface Utilization, Packet
     Errors/Loss, Latency, Uptime, Availability, Temperature sofern vorhanden), Liste der Netzwerkinterfaces inkl.
     SNMP-Details und zugeordneter Templates.
   - **Tab „Discovery & Gruppen“:** Hostgruppen, Netzwerksegmente, Monitoring Templates, automatische Discovery-Regeln
     und erkannte Geräte.
   - **Aktivierung:** `app.routes.ts`, `nav-items.ts` (`ready: true`).

## Fallen

- **HTTP-Redirect oder falscher Endpoint:** Manche Nutzer geben `https://zabbix.local` statt
  `https://zabbix.local/api_jsonrpc.php` ein → sauber normalisieren (Vorschau des Endpoints im Dialog zeigen).
- **HTTP (unverschlüsselt):** Bei `http://` klaren Hinweis anzeigen, dass der API-Token unverschlüsselt übertragen wird.
- **Zabbix-Item-Vielfalt:** Unterschiedliche Zabbix-Templates (Linux Agent, Cisco SNMP, MikroTik, Generic SNMP) nutzen
  unterschiedliche Item-Keys; robuste Mapping-Regeln mit Fallback (und Anzeige der rohen Zabbix-Items im Detailpanel,
  damit nichts verloren geht).

## Tests

- **Rust, rein:** URL-Normalisierung, Zabbix JSON-RPC Request/Response-Parser (6.0 vs. 7.0 Auth-Header, JSON-RPC-Fehler
  wie `-32602`/`-32500`), Item-zu-Metrik-Mapping (Linux Agent, Generic SNMP v2c/v3, fehlende Temperatur), Maskierung
  von Secrets in `Debug`/Errors.
- **Rust, Integration:** Lokaler Mock-HTTP-Server (`tokio::net::TcpListener`) + `MemorySecretStore`: Verbindungstest
  (Erfolg, falscher Token, Timeout, HTTP 500), Hosts + SNMP v1/v2c/v3 + Discovery + Metriken abrufen, Löschen eines
  Servers entfernt Keychain-Eintrag.
- **Vitest:** `monitoring-logic.spec.ts` (Filterung nach Gerätetyp/Gruppe/Segment, SNMP-Badge-Formatierung,
  Metrik-Aufbereitung), `monitoring.store.spec.ts` mit `FakeBackendApi`.

## Nicht in diesem Prompt

Echtzeit-Monitoring-Dashboard mit Zeitreihen-Charts, historische Abfragen (`history.get`/`trend.get`) und Alerts /
Acknowledgement (Prompt `009`); Topologie-Graph (Prompt `010`).

## Fertig, wenn

- [ ] Design & Spike (`008-monitoring-zabbix-verbindung-hosts.design.md`) freigegeben 🛑
- [ ] Mehrere Zabbix-Server lassen sich verwalten und testen; Zugangsdaten liegen ausschließlich im OS-Schlüsselbund
      (per Code-Suche und Test belegt)
- [ ] Hosts, Interfaces inkl. SNMP v1/v2c/v3, Hostgruppen, Templates, Discovery und aktuelle Metriken funktionieren
- [ ] Zabbix-Platzhalter in `Tools & Integrations` und `Dashboard` durch echten Status ersetzt
- [ ] Tests oben grün, `pnpm check` grün, Doku ergänzt; Review auf Secret-Handling durchgeführt

Kein Commit ohne Rückfrage.
