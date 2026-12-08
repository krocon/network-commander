> [English](README.md) · [Deutsch](README-de.md) · [Français](README-fr.md) · [Español](README-es.md) · **[Polski](README-pl.md)** · [Русский](README-ru.md)

# Network Commander

Szybki i prosty skaner sieci LAN na desktop: jedno kliknięcie i po kilku sekundach na liście pojawiają się wszystkie
urządzenia w sieci lokalnej — wraz z adresami IPv4 i IPv6, adresem MAC, producentem, nazwami hosta i statusem ping.
Tauri 2 + Angular 22 + Rust, bez uprawnień roota, bez zewnętrznych narzędzi, bez chmury.

## Funkcje

- **Skanowanie w kilka sekund**: ICMP Echo na każdy adres w sieci (trzy rundy dla cichych urządzeń) oraz równoległy
  odczyt systemowej tablicy ARP — dzięki temu widać również urządzenia, których zapora odrzuca ping. Sieć `/24` skanuje
  się około 4 s.
- **Nazwy z trzech źródeł**: odwrotny DNS z routera (zna swoich klientów DHCP), odwrotny mDNS bezpośrednio z urządzenia
  (Bonjour: iPhone’y, Maki, Shelly, Sonos …) oraz NetBIOS (Windows, NAS, Samba) wraz z grupą roboczą.
- **Producent** z wbudowanych rejestrów IEEE (MA-L, MA-M, MA-S); prywatne (losowe) adresy MAC są odpowiednio oznaczane.
- **IPv6**: ICMPv6 Echo na adres wszystkich węzłów łącza (`ff02::1`), tablica NDP przypisuje adresy do urządzeń; adresy
  lokalne i globalne w osobnych kolumnach. Urządzenia korzystające wyłącznie z IPv6 również się pojawiają.
- **Otwarte porty TCP** (22 najpopularniejsze: SSH, HTTP(S), SMB, drukarki, AirPlay, Proxmox …), z możliwością
  wyłączenia.
- **Skan portów wybranego urządzenia** w panelu szczegółów (`⌘T`, konfiguracja `⌘G`): N najczęstszych portów TCP
  (ranking z Nmap), wszystkie 65 535 portów (około 3,5 minuty) lub własna lista, np. `80, 443, 1000-1100`, z paskiem
  postępu i zatrzymywaniem. Wykryte porty aplikacja zapamiętuje („zapamiętane porty”): każde skanowanie sprawdza je
  dodatkowo, a opcja „N najczęstszych” dołącza je automatycznie; można je wyczyścić w Ustawieniach.
- **Jednorazowe skanowanie lub skanowanie na żywo** (menu przy przycisku startu): skanowanie na żywo powtarza się
  cyklicznie, lista pozostaje na ekranie, aktualizowane są tylko zmienione komórki (krótko błyskają), a kolumna
  „Zmieniono” pokazuje czas zmiany.
- **Okno skanowania** („Zakres”): interfejs z nazwą, adresem MAC, IP/maską i bramą; podzakres Od/Do, zapisywanie i
  ponowne używanie zakresów.
- Kolumny wzorowane na LanScan: Adres IPv4, IPv6 lokalny/globalny, Adres MAC, Nazwa hosta, Ping, Producent, Nazwa DNS,
  Nazwa mDNS, Nazwa SMB, Domena SMB, Porty TCP, Komentarze.
- **Szczegóły** po prawej: wszystkie adresy i nazwy wybranego urządzenia, rola (Router, Ten komputer) oraz skanowana
  sieć.
- **Własne nazwy i komentarze** dla każdego urządzenia (zapisywane według adresu MAC, przetrwają zmianę adresu DHCP).
- Kolumny puste dla wszystkich urządzeń są automatycznie ukrywane (można wyłączyć).
- **Sześć języków** (polski, angielski, niemiecki, francuski, hiszpański, rosyjski): automatyczne wykrywanie języka
  systemu (`system`) lub ręczny wybór w Ustawieniach (`de`, `en`, `fr`, `es`, `pl`, `ru`).
- Wyszukiwanie po wszystkich nazwach i adresach, eksport do CSV, wybór kolumn, 17 schematów kolorów, skróty klawiszowe.
- Automatyczne skanowanie przy uruchomieniu (można wyłączyć).

Bez wybranego podzakresu skanowana jest cała sieć interfejsu do `/22`, a w większych sieciach podsieć `/24` wokół
własnego adresu; podzakres może liczyć najwyżej 1024 adresy.
Wszystkie zapytania pozostają wyłącznie w sieci lokalnej.

## Platformy

Skanowanie działa na razie w systemie **macOS**. Przy pierwszym skanowaniu macOS pyta o uprawnienie „Sieć lokalna”; bez
niego system nie udostępnia tablicy ARP (brakuje wówczas adresów MAC i producentów — aplikacja o tym informuje).
Uprawnienie można nadać później w Ustawienia systemowe → Prywatność i ochrona → Sieć lokalna. Bez niego odpowiadają
tylko router i własny Mac. Samodzielnie zbudowane pakiety są podpisywane *ad hoc*, więc po każdej nowej kompilacji
macOS pyta ponownie.

## Rozwój

Wymagania: Node ≥ 22, pnpm 12, Rust stable.

| Cel | Polecenie |
|---|---|
| Uruchomienie aplikacji | `pnpm tauri:dev` |
| Tylko interfejs w przeglądarce (bez skanowania) | `pnpm start` |
| Wszystkie sprawdzenia | `pnpm check` |
| Prawdziwe skanowanie jako test | `cargo test --manifest-path src-tauri/Cargo.toml --lib real_scan -- --ignored --nocapture` |
| Budowanie dla macOS | `pnpm tauri:build:mac` |

Architektura i decyzje projektowe: [docs/pl/architecture.md](docs/pl/architecture.md), schematy kolorów: [docs/pl/themes.md](docs/pl/themes.md), zasady pracy: [CLAUDE.md](CLAUDE.md).

## Licencja

MIT — informacje o oprogramowaniu firm trzecich zawiera plik [NOTICE.md](NOTICE.md).
