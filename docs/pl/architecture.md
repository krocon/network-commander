> [English](../architecture.md) · [Deutsch](../de/architecture.md) · [Français](../fr/architecture.md) · [Español](../es/architecture.md) · **[Polski](architecture.md)** · [Русский](../ru/architecture.md)

# Architektura

Network Commander to skaner sieci LAN: jeden główny widok z listą urządzeń, panelem szczegółów i paskiem stanu, a do
tego okno skanowania (interfejs, podzakres) oraz Ustawienia.

## Warstwy

```
Angular (src/app)                      Rust (src-tauri/src)
  features/lan/lan.page  ─┐              commands/  (cienkie, znają Tauri)
  features/lan/lan.store ─┼─ BackendApi ─► lan.rs, settings.rs, system.rs, files.rs
  core/settings          ─┘   (invoke)       │
                    ◄── lan://state ──────── services/  (bez Tauri)
                         (listen)              lan/ (skan), neighbors, exec, settings_store
```

- Wyłącznie `core/backend/call.ts` wywołuje `invoke()`, a wyłącznie `core/backend/events.ts` wywołuje `listen()`; cała
  reszta korzysta z `BackendApi` (testy: `src/testing/fake-backend-api.ts`).
- Wyłącznie `lib.rs` oraz `commands/` znają Tauri; usługi zgłaszają zdarzenia przez trait `Notifier` (testy:
  `Recorder`).

## Polecenia (Commands)

| Polecenie | Przeznaczenie |
|---|---|
| `system_info` | Wersja, system, ścieżka ustawień, `scanSupported`, `locale` (język systemu) |
| `set_language` | Język komunikatów backendu (błędy, wskazówki, etykiety): `de`, `en`, `fr`, `es`, `pl`, `ru` |
| `set_window_chrome` | Kolory ramy okna zgodne ze schematem kolorów, wyświetla okno |
| `settings_load`, `settings_save` | Ustawienia jako pojedynczy obiekt JSON (`<app-data>/settings.json`, ≤ 1 MiB, atomowo) |
| `file_save_text` | Eksport CSV: natywne okno zapisu, ścieżka nigdy nie pochodzi z frontendu |
| `lan_interfaces` | Interfejsy z IPv4: nazwa systemowa (`networksetup`), MAC, maska, brama, zakres domyślny |
| `lan_scan_start` | `LanScanOptions`: interfejs, podzakres (walidowany), porty TCP, `extraPorts` (zapamiętane), `keep` (runda na żywo) |
| `lan_scan_stop`, `lan_scan_clear`, `lan_scan_state` | Zatrzymanie skanowania, wyczyszczenie wyników, odczyt stanu |
| `lan_port_scan_start` | Skan portów urządzenia z listy: `PortScanSpec` (`common` z `top` i `extra`, `all`, `list`) |
| `lan_port_scan_stop`, `lan_port_scan_state` | Zatrzymanie skanowania portów, odczyt stanu |

Zdarzenie `lan://state` — cały `LanScanState`, wysyłany najwyżej co 120 ms (podczas wykrywania zawsze, aby zachować
płynny postęp). `scanId` rośnie monotonicznie; frontend odrzuca stany ze starszych skanów.

Zdarzenie `lan://ports` — cały `PortScanState` (urządzenie, opis, ukończone/łącznie, otwarte porty), najwyżej co
150 ms; również posiada własny `scanId`.

## Przebieg skanowania (`services/lan/mod.rs`)

1. **Sieć**: interfejs z ustawień, w przeciwnym razie interfejs trasy domyślnej (`route -n get default`), a w
   ostateczności pierwszy dostępny. Zakres: wybrany podzakres (w sieci interfejsu, ≤ 1024 adresy,
   `network::check_range`), w przeciwnym razie cała sieć do `/22` albo podsieć `/24` wokół własnego adresu
   (`network::scan_range`). Z flagą `keep` (skanowanie na żywo) urządzenia z tej samej sieci pozostają i są
   aktualizowane.
2. **Wykrywanie (2,6 s)**: zadanie wysyła ICMP Echo pod każdy adres (rundy w 0, 800 i 1600 ms; kolejne tylko do
   milczących hostów) oraz datagram UDP na port 9, aby system rozwiązał ARP nawet bez gniazda ICMP. Zadanie główne
   odbiera odpowiedzi i co 400 ms odczytuje tablicę ARP (macOS: sysctl routingu we własnym procesie, `route_dump.rs`).
   Każde nowo wykryte urządzenie od razu uruchamia zapytania o nazwy.
3. **Nazwy** dla każdego urządzenia (najwyżej 48 równocześnie, po 1,5 s): PTR w resolverze (pierwszy `nameserver` IPv4 z
   `/etc/resolv.conf`, inaczej brama), PTR przez unicast mDNS na `<ip>:5353` oraz NetBIOS Node Status na `<ip>:137`.
   Priorytet nazw: DNS > mDNS > NetBIOS. Z opcją `ports`: połączenie TCP na 22 typowe porty (`ports.rs`, ≤ 96
   równocześnie, 800 ms), raz na urządzenie.
4. **IPv6**: ICMPv6 Echo na `ff02::1` z każdego własnego adresu; następnie odczyt tablicy NDP (ten sam sysctl) i
   dopasowanie po adresie MAC.
5. Zakończenie: faza `done`; `stop` przerywa zadanie — `JoinSet` sprząta wszystkie podzadania i gniazda.

## Skan portów urządzenia (`services/lan/portscan.rs`)

Połączenie TCP na każdy port z listy, 128 równoczesnych workerów (pula współdzieląca atomowy indeks), 700 ms na port,
bez uprawnień roota. Opcja „N najczęstszych portów” pobiera pierwsze N pozycji z rankingu `nmap_ports.rs` (na podstawie
`nmap-services` z Nmap, wszystkie wpisy TCP o częstotliwości > 0 posortowane malejąco; licencja w
[NOTICE.md](../../NOTICE.md)). Przeskanowanie wszystkich 65 535 portów jednego urządzenia trwa około 3,5 minuty. Nowy
skan portów kończy aktualnie trwający; po zakończeniu znalezione porty trafiają do `openPorts` urządzenia.

ICMP korzysta z gniazd datagramowych (`socket2`, opakowanych jako Tokio `UdpSocket`), co pod macOS nie wymaga uprawnień
roota. macOS zwraca odpowiedzi IPv4 z nagłówkiem IP, natomiast Linux bez niego; `icmp::parse_echo_reply` obsługuje oba
warianty i rozpoznaje własne odpowiedzi po ładunku.

## Bezpieczeństwo

- Brak wywołań powłoki: `exec::run` uruchamia wyłącznie ścieżki bezwzględne z jawną listą argumentów, `LC_ALL=C`,
  `kill_on_drop`, limitem czasu i limitem 4 MiB wyjścia. Uruchamiane są wyłącznie systemowe polecenia `route`,
  `ifconfig` oraz `networksetup`.
- Dane zewnętrzne (nazwy z sieci) są wyświetlane wyłącznie jako tekst (`textContent`, interpolacja Angulara); parsery
  DNS i NetBIOS są przetestowane pod kątem uciętych pakietów i pętli wskaźników.
- Eksport CSV neutralizuje formuły arkuszy kalkulacyjnych (dodaje `'` przed `= + - @`).
- CSP bez `unsafe-eval`; okno może jedynie nasłuchiwać zdarzeń (`capabilities/default.json`).
- Brak jakichkolwiek zapytań do Internetu.

## Frontend

- `features/lan/lan-logic.ts`: wiersze (`DeviceRow`), stabilny klucz (MAC > IPv4 > IPv6), wyszukiwanie, sortowanie,
  teksty, CSV.
- `features/lan/device-table.ts`: GuiExpert Table; model powstaje raz dla danego zestawu kolumn. Gdy lista urządzeń się
  nie zmienia, `TableApi.updateCells` aktualizuje tylko zmienione komórki (klasa `cell-updated`, krótki błysk) oraz
  znacznik czasu „Zmieniono”; gdy urządzenia przybywają lub znikają, wywołuje `setRows` + `reSort` + przywrócenie
  zaznaczenia i fokusu po kluczu, a przy zmianie liczby wierszy `repaintHard`.
- `core/i18n`: `I18n.t()` przechowuje wszystkie teksty w sześciu językach (`messages.de.ts`, `messages.en.ts`,
  `messages.fr.ts`, `messages.es.ts`, `messages.pl.ts`, `messages.ru.ts`); język pochodzi z ustawień (`de`, `en`, `fr`,
  `es`, `pl`, `ru`) lub z automatycznego wykrywania języka systemu (`system`), a `<html lang>` i backend
  (`set_language`) podążają za tym wyborem.
- `features/lan/lan.store.ts`: stan, interfejsy, opcje z ustawień, start/stop/czyszczenie, pętla na żywo (kolejna runda
  5 s po zakończeniu poprzedniej), komunikaty błędów.
- `features/lan/port-scan-dialog.ts` + `port-scan-logic.ts`: N najczęstszych portów, wszystkie porty lub własna lista
  (te same reguły walidacji co w Rust); menu „Skan portów ▾” z postępem i wynikiem znajduje się w `device-detail.ts`.
- `features/lan/scan-setup-dialog.ts` + `scan-setup-logic.ts`: interfejs z nazwą, MAC, IP/maską i bramą; podzakres
  Od/Do z tymi samymi regułami co w Rust oraz zapisane zakresy (zapisywanie, usuwanie, resetowanie).
- Ustawienia (`core/settings`): schemat kolorów, panel szczegółów (otwarty, szerokość), autostart, interfejs, podzakres,
  zapisane zakresy, sprawdzanie portów, rodzaj skanowania (jednorazowe/na żywo), skan portów (tryb, liczba, lista),
  zapamiętane porty, język, ukryte i puste kolumny, własne nazwy/komentarze. `mergeSettings` naprawia nieznane wartości.
