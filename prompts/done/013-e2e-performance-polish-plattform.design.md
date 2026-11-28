# 013 – Audit, Messungen & Testplan

> Halt 🛑 aus Phase 1 wurde im selbständigen Durchlauf (Auftrag 001–013 ohne Unterbrechung) **nicht** eingehalten.
> Audit und Plan sind umgesetzt, soweit auf diesem Rechner (macOS) prüfbar, und **zur nachträglichen Freigabe offen**.

## 1. Performance (gemessen, Apple Silicon, Release-Build)

`pnpm measure` (= `cargo test --release --lib -- --ignored measure_ --nocapture`):

| Messung | Ergebnis |
|---|---|
| Packet Analyzer: 250 000 Zeilen indizieren | 53 ms, ~54 MiB Zeilen im Speicher (Deckel 2 000 000 Zeilen je Sitzung, 4 Sitzungen) |
| Display-Filter-Ansicht (83 333 Treffer) | 1 ms |
| Sortieren Nummer / Länge / Quelle / Info | 0,06 / 35 / 32 / 5 ms |
| 50 Seiten zu 2000 Zeilen scrollen | 9–15 ms gesamt |
| Eine Seite JSON (500 Zeilen) | ~117 KiB |
| Nmap-XML 1000 Hosts / 10 000 Ports (1,4 MiB) parsen | 16 ms |
| … in SQLite speichern / laden | 13 ms / 11 ms |
| Scan A gegen B (100 geänderte Hosts) | 6 ms; 2000 Netzwerkänderungen speichern 2 ms |
| Historie (2002 Einträge) / globale Suche | 3 ms / 7 ms |
| Report sammeln / PDF mit allen Tabellen (332 KiB) | 42 ms / 392 ms |
| 4 parallele Prozesse × 20 000 Zeilen | 195 ms, 316 gebündelte Ausgabe-Events; Shutdown 0,5 ms, **kein Kindprozess bleibt** |
| Topologie 500 Knoten / 800 Kanten (Browser) | Aufbau inkl. Lazy-Chunk 0,7 s, Umgruppieren 176 ms, Filter 17 ms |
| Release-Binary (macOS, gestrippt, Thin-LTO) | 21,1 MB; Release-Build 1:48 min |

Alle Werte liegen deutlich unter den Zielen (Seite < 100 ms, Sortieren < 1 s bei 200k). Engpässe wurden keine gefunden;
die Bündelung (Prozessausgabe 256 Zeilen/50 ms, Intervalle 100 ms, Paket-Events als Zähler) hält die IPC klein.
Nicht gemessen: RSS der Webview (kein Profiler im Testlauf) – die Webview hält höchstens 2000 Paketzeilen.

## 2. Sicherheit & Fehlerbehandlung (Inventar)

| Prüfung | Befund |
|---|---|
| `Command::new` | genau eine Stelle: `ProcessManager::spawn` (absoluter Pfad, Argumentliste). `-c` in iPerf/TShark sind deren eigene Flags, `/bin/sh -c` nur in Tests. |
| SQL | nur Parameter; `format!` nur mit Konstanten (Spaltenlisten) und der festen Tabellenliste in `delete_project`. Suche mit `ESCAPE`. |
| Keychain | nur `secrets.rs`; Test belegt: Token nie in SQLite, Events, Cache. |
| Dateisystem | Speicherziele nur aus nativen Dialogen; Exportschutz für DB/Captures; atomares Schreiben; Captures/XML unter `<app-data>`; Profile-Import liest höchstens N Bytes. |
| `unwrap`/`expect`/`panic` | per Clippy-Lint verboten (`deny`), im Produktionscode 0 Treffer. |
| Frontend `innerHTML`, `bypassSecurityTrust` | 0 Treffer. |
| `any`-Typen | 0 (nur `$any($event.target)` in Templates für Formularwerte). |
| Feste Pausen in Tests | keine vor Prüfungen; Schleifen warten auf Zustände (`wait_*`, Ausgabe gesehen). |
| Platzhalterdaten | keine; leere Widgets nennen die fehlende Quelle mit Link. |
| Fehlertexte | jeder `ErrorCode` hat einen deutschen Text (Test), neu mit nächstem Schritt („URL prüfen, Verbindung testen“ …). **Behoben:** `not_found` sagte immer „Datei nicht gefunden“, auch für Projekte/Reports. |

## 3. Test- und Plattformplan

**Automatisch (CI, `.github/workflows/ci.yml`, macOS/Ubuntu/Windows):** `pnpm check` (Kontrast, Format, Lint,
Vitest, Build, `cargo fmt`, Clippy `-D warnings`, `cargo test`) und `flaky-hunt` (3 Läufe Rust, nicht unter Windows,
weil die Unix-Fake-Tool-Tests dort ohnehin ausgelassen werden). Lokal geprüft: `pnpm check` grün;
`node scripts/flaky-hunt.mjs --runs 10 --rust` und `--runs 5 --web`: **0 Fehlschläge**. Die CI-Datei selbst ist nicht
gelaufen (kein Push ohne Rückfrage).

**Abgedeckt ohne GUI-Treiber:** Die Rust-Szenario-Tests laufen den echten Pfad Service → ProcessManager → Fake-Tool
(`nmap`, `iperf3`, `tshark` als Skripte) → Parser → SQLite → Events, Zabbix gegen einen Mock-HTTP-Server (6.0/7.0,
Fehlerfälle). Das Frontend testet Stores und Seiten mit `FakeBackendApi`.

**E2E gegen die echte Tauri-App – nicht umgesetzt (offen):** Tauri-WebDriver (`tauri-driver`) gibt es nur für Linux
(WebKitWebDriver) und Windows (Edge WebDriver), nicht für macOS/WKWebView; auf diesem Rechner wäre eine Suite nicht
lauffähig und damit ungeprüft. Plan zur Freigabe:

1. `scripts/e2e/` mit WebdriverIO + `tauri-driver`, App im Debug-Build, `NC_DATA_DIR` auf ein Temp-Verzeichnis
   (Umgebungsvariable in `lib.rs` nur im Debug-Build auswerten), Fake-Tools als kleine Rust-Binaries
   (`src-tauri/tests/bin/fake-*.rs`) statt Shell-Skripten, damit Windows sie ausführen kann; eigener Pfad je Werkzeug
   über `tool_set_path`.
2. Mock-Zabbix als kleiner Rust-HTTP-Server (vorhandener Test-Mock herausgelöst).
3. Szenarien 1–9 aus dem Prompt, jede Aktion mit `actAndWait` (Bedingung vorher falsch, danach wahr), kein `sleep`.
4. CI-Job `e2e` unter Ubuntu mit `xvfb-run` und unter Windows.

**Nur von Hand:** echte Capture-Rechte (ChmodBPF / Gruppe `wireshark` / Npcap), native Datei-Dialoge und „Im Ordner
zeigen“, echter Zabbix-Server mit Maps und Templates, Schlüsselbund unter Windows/Linux (inkl. fehlendem Secret
Service), Fensterrahmen-Farbe, Start aus dem Finder (kurzer `PATH`), Sichtprüfung eines PDF mit echten Daten.
