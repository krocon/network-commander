# 008 – Network Monitoring: Zabbix-Verbindung – Spike & Design

> Halt 🛑 aus Phase 1 wurde im selbständigen Durchlauf (Auftrag 001–013 ohne Unterbrechung) **nicht** eingehalten.
> Das Design ist umgesetzt und **zur nachträglichen Freigabe offen**.

## 1. `keyring` und Plattformverhalten

- Crate `keyring` 4.2 mit der v1-API (`Entry::new(service, user)`, `set_password`, `get_password`,
  `delete_credential`, `Error::NoEntry`). Service-Name `io.github.krocon.networkcommander`, Benutzer
  `zabbix-server-<id>` (`secrets::zabbix_key`).
- macOS: Keychain (Login-Schlüsselbund). Windows: Credential Manager. Linux: Secret Service (GNOME Keyring,
  KWallet). Fehlt der Dienst, liefert `keyring` einen Fehler → `KeychainError` mit der Meldung von `keyring`
  (nennt den Eintrag, nie den Wert). **Kein Klartext-Fallback**: Speichern schlägt dann fehl, der Server wird nicht
  mit „Token gesetzt“ markiert.
- `Secret` (`services/secrets.rs`): `Debug`/`Display` zeigen `***`, beim Drop werden die Bytes überschrieben. Nur
  `ZabbixClient` ruft `expose()` beim Senden auf.
- In SQLite steht nur `secret_set` (0/1). Das Frontend schickt das Secret genau einmal mit `zabbix_server_save` und
  hält es danach nicht (Formularfeld wird geleert).
- Binärgrößen-Delta `reqwest` (rustls) + `keyring`: im Release-Build gemessen in 013 (siehe Abschlussbericht).

## 2. Zabbix-API-Mapping

- Transport: `reqwest` 0.13, `default-features = false`, `json` + `rustls` (keine OpenSSL-Abhängigkeit).
  Zertifikatsprüfung an; „Zertifikat nicht prüfen“ ist eine ausdrückliche Option je Server (Labornetz). Zeitlimit
  15 s je Aufruf (Verbindungsaufbau 10 s). URL wird normalisiert (`…/api_jsonrpc.php` ergänzt, nur http/https).
- Version: `apiinfo.version` ohne Anmeldung. Ab 6.4 Token im Header `Authorization: Bearer`, darunter im Feld `auth`.
  `user.login` mit `username` (≥ 5.4) bzw. `user` (älter); Sitzung wird mit `user.logout` beendet.
- Fehler: HTTP-Status/Verbindung → `NetworkError`, TLS → `TlsError`, „Not authorised“/„Session terminated“/
  Login-Fehler → `AuthFailed`, sonstige JSON-RPC-Fehler → `RemoteError` (Text von Zabbix, ohne Anfrage).
- Methoden: `host.get` (Interfaces, Gruppen, Templates, Inventar, Verfügbarkeit), `hostgroup.get`, `template.get`,
  `item.get` (je Host, gefiltert per `search` auf Key-Präfixe), `dhost.get`/`drule`-Daten für Discovery,
  `history.get`/`trend.get` (009, Trends ab 48 h, höchstens 2000 Punkte), `problem.get`, `event.get`, `trigger.get`,
  `alert.get`, `event.acknowledge` (009).
- Kennzahlen (`zabbix_client::map_metrics`), jeweils mit Quelle (Item-Key), damit sichtbar ist, woher ein Wert kommt;
  fehlt ein passendes Item, bleibt die Kennzahl leer (keine Schätzung):
  - CPU: `system.cpu.util` (ohne Modus), `cpu.util`, `system.cpu.load.percent`; sonst 100 − `…util[,idle]`.
  - Speicher: `vm.memory.utilization`, `vm.memory.pused`, `vm.memory.size[pused]`.
  - Datenträger: höchster Wert von `vfs.fs.size[…,pused]` / `vfs.fs.dependent.size[…,pused]`.
  - Netz ein/aus/Fehler: Summe `net.if.in[…]`, `net.if.out[…]`, `net.if.*.errors[…]`; Auslastung aus
    `net.if.speed[…]` mit dem passenden in/out-Item.
  - Latenz/Verlust/Erreichbarkeit: `icmppingsec` (s → ms), `icmppingloss`, `icmpping`.
  - Uptime: `system.uptime`, `system.net.uptime`, `system.hw.uptime`; Temperatur: höchster Wert von
    `sensor.temp*` oder Keys/Namen mit „temperature“.
  - SNMP-Community in Interface-Details wird maskiert (`mask_community`).

## 3. Verträge

- DTOs: `src-tauri/src/models/zabbix.rs` ↔ `src/app/core/models/zabbix.models.ts`.
- Fehlercodes: `AuthFailed`, `NetworkError`, `TlsError`, `KeychainError`, `RemoteError` (Rust `error.rs`,
  TS `app-error.ts` mit deutschen Texten).
- Commands (`commands/monitoring.rs`): `zabbix_servers`, `zabbix_server_save`, `zabbix_server_delete`,
  `zabbix_server_test`, `zabbix_hosts`, `zabbix_host_metrics`, `zabbix_discovery`, `zabbix_dashboard`,
  `zabbix_metric_history`, `zabbix_problems`, `zabbix_problem_history`, `zabbix_acknowledge`,
  `zabbix_integrations`.
- Migration 7: `zabbix_servers` (ohne Secret), `zabbix_host_cache`, `zabbix_seen_events`.

## Review Secret-Handling

- Test `connects_reads_hosts_metrics_discovery_and_never_stores_the_token`: Token liegt nur im `SecretStore`;
  SQLite-Dump, Ereignisse und Host-Cache enthalten weder Token noch SNMP-Community.
- Fehlertexte: `parse_response` gibt nur Zabbix-Meldung/Daten wieder, nie den Request-Body; `Secret` maskiert sich in
  `Debug`. Kein `log`/`println` mit Anfragen.
- Frontend: Secret nur im Formular-Signal bis zum Speichern; Settings-Dokument enthält nichts davon.

## Offen (Handprüfung)

- Kein Zabbix-Server verfügbar: geprüft mit Mock-HTTP-Server (Versionen 6.0 und 7.0, Fehlerfälle). Echte Server und
  Templates (Linux by Zabbix agent, SNMP-Geräte, ICMP Ping) von Hand prüfen.
- Schlüsselbund auf Windows/Linux (inkl. fehlendem Secret-Service-Daemon) von Hand prüfen.
