> [English](../architecture.md) · [Deutsch](../de/architecture.md) · **[Français](architecture.md)** · [Español](../es/architecture.md) · [Polski](../pl/architecture.md) · [Русский](../ru/architecture.md)

# Architecture

Network Commander est un scanner LAN de bureau : une vue principale réunissant la liste des appareils, le panneau de
détails et la barre d’état, accompagnée de la boîte de dialogue d’analyse (interface, sous-plage) et des Paramètres.

## Couches

```
Angular (src/app)                      Rust (src-tauri/src)
  features/lan/lan.page  ─┐              commands/  (fines, connaissent Tauri)
  features/lan/lan.store ─┼─ BackendApi ─► lan.rs, settings.rs, system.rs, files.rs
  core/settings          ─┘   (invoke)       │
                    ◄── lan://state ──────── services/  (sans Tauri)
                         (listen)              lan/ (analyse), neighbors, exec, settings_store
```

- Seul `core/backend/call.ts` appelle `invoke()` et seul `core/backend/events.ts` appelle `listen()` ; tout le reste
  passe par `BackendApi` (tests : `src/testing/fake-backend-api.ts`).
- Seuls `lib.rs` et `commands/` connaissent Tauri ; les services notifient via le trait `Notifier` (tests :
  `Recorder`).

## Commandes

| Commande | Rôle |
|---|---|
| `system_info` | Version, système, chemin des paramètres, `scanSupported`, `locale` (langue du système) |
| `set_language` | Langue des messages du backend (erreurs, indications, libellés) : `de`, `en`, `fr`, `es`, `pl`, `ru` |
| `set_window_chrome` | Applique les couleurs du thème au cadre de fenêtre et affiche la fenêtre |
| `settings_load`, `settings_save` | Paramètres sous forme d’un unique objet JSON (`<app-data>/settings.json`, ≤ 1 Mio, atomique) |
| `file_save_text` | Export CSV : boîte d’enregistrement native, le chemin ne provient jamais du frontend |
| `lan_interfaces` | Interfaces avec IPv4 : nom système (`networksetup`), MAC, masque, passerelle, plage par défaut |
| `lan_scan_start` | `LanScanOptions` : interface, sous-plage (validée), ports TCP, `extraPorts` (appris), `keep` (cycle en direct) |
| `lan_scan_stop`, `lan_scan_clear`, `lan_scan_state` | Arrêter l’analyse, effacer les résultats, lire l’état |
| `lan_port_scan_start` | Scan de ports d’un appareil de la liste : `PortScanSpec` (`common` avec `top` et `extra`, `all`, `list`) |
| `lan_port_scan_stop`, `lan_port_scan_state` | Arrêter le scan de ports, lire l’état |

Événement `lan://state` — l’intégralité de `LanScanState`, émis au maximum toutes les 120 ms (toujours émis pendant la
découverte pour maintenir une progression fluide). `scanId` s’incrémente ; le frontend ignore les états des analyses
précédentes.

Événement `lan://ports` — l’intégralité de `PortScanState` (appareil, description, terminés/total, ports ouverts), au
maximum toutes les 150 ms ; dispose également de son propre `scanId`.

## Déroulement d’une analyse (`services/lan/mod.rs`)

1. **Réseau** : interface issue des paramètres, sinon celle de la route par défaut (`route -n get default`), sinon la
   première disponible. Plage : la sous-plage choisie (dans le réseau de l’interface, ≤ 1 024 adresses,
   `network::check_range`), sinon tout le réseau jusqu’à `/22`, sinon le `/24` autour de l’adresse locale
   (`network::scan_range`). Avec `keep` (analyse en direct), les appareils du même réseau sont conservés et mis à jour.
2. **Découverte (2,6 s)** : une tâche envoie un ICMP Echo à chaque adresse (passages à 0, 800 et 1 600 ms ; les
   passages suivants ne visent que les hôtes silencieux) ainsi qu’un datagramme UDP sur le port 9 afin que le système
   résolve ARP même sans socket ICMP. La tâche principale lit les réponses et interroge la table ARP toutes les 400 ms
   (macOS : sysctl de routage dans le même processus, `route_dump.rs`). Chaque nouvel appareil lance aussitôt ses
   requêtes de noms.
3. **Noms** par appareil (au plus 48 simultanément, 1,5 s chacun) : PTR auprès du résolveur (premier `nameserver` IPv4
   de `/etc/resolv.conf`, sinon la passerelle), PTR par mDNS unicast vers `<ip>:5353` et NetBIOS Node Status vers
   `<ip>:137`. Priorité : DNS > mDNS > NetBIOS. Avec `ports` : connexion TCP vers 22 ports courants (`ports.rs`,
   ≤ 96 simultanément, 800 ms), une fois par appareil.
4. **IPv6** : ICMPv6 Echo vers `ff02::1` depuis chaque adresse locale, puis lecture de la table NDP (même sysctl) avec
   association par adresse MAC.
5. Fin : phase `done` ; `stop` interrompt la tâche — les `JoinSet` nettoient proprement toutes les sous-tâches et
   sockets.

## Scan de ports d’un appareil (`services/lan/portscan.rs`)

Connexion TCP vers chaque port de la liste avec 128 workers simultanés (pool partageant un index atomique), 700 ms par
port, sans droits root. « Les N ports les plus courants » prend les N premiers de `nmap_ports.rs` (issu de
`nmap-services` de Nmap, toutes les entrées TCP de fréquence > 0 classées par fréquence ; licence voir
[NOTICE.md](../../NOTICE.md)). L’analyse des 65 535 ports d’un appareil prend environ 3,5 minutes. Un nouveau scan de
ports annule le scan en cours ; à la fin, les ports trouvés sont ajoutés aux `openPorts` de l’appareil.

ICMP passe par des sockets datagramme (`socket2`, encapsulés en `UdpSocket` Tokio), sans droits root sous macOS. macOS
renvoie les réponses IPv4 avec l’en-tête IP, contrairement à Linux ; `icmp::parse_echo_reply` gère les deux cas et
identifie ses propres réponses grâce à la charge utile.

## Sécurité

- Aucun appel au shell : `exec::run` n’exécute que des chemins absolus avec liste d’arguments explicite, `LC_ALL=C`,
  `kill_on_drop`, délai maximal et plafond de 4 Mio en sortie. Seuls les binaires système `route`, `ifconfig` et
  `networksetup` sont lancés.
- Les données externes (noms provenant du réseau) sont toujours affichées comme texte brut (`textContent`,
  interpolation Angular) ; les parseurs DNS et NetBIOS sont testés contre les paquets tronqués et les boucles de
  pointeurs.
- L’export CSV neutralise les formules de tableur (préfixe `'` devant `= + - @`).
- CSP stricte sans `unsafe-eval` ; la fenêtre est uniquement autorisée à écouter des événements
  (`capabilities/default.json`).
- Aucune requête vers Internet.

## Frontend

- `features/lan/lan-logic.ts` : lignes (`DeviceRow`), clé stable (MAC > IPv4 > IPv6), recherche, tri, textes, CSV.
- `features/lan/device-table.ts` : GuiExpert Table ; le modèle est créé une fois par jeu de colonnes. Si l’ensemble des
  appareils reste identique, `TableApi.updateCells` ne réécrit que les cellules modifiées (classe `cell-updated`, bref
  surlignage) et l’horodatage « Modifié » ; si des appareils arrivent ou disparaissent, `setRows` + `reSort` +
  restauration de la sélection et du focus par clé, avec `repaintHard` lorsque le nombre de lignes change.
- `core/i18n` : `I18n.t()` contient tous les textes en six langues (`messages.de.ts`, `messages.en.ts`,
  `messages.fr.ts`, `messages.es.ts`, `messages.pl.ts`, `messages.ru.ts`) ; la langue provient des paramètres (`de`,
  `en`, `fr`, `es`, `pl`, `ru`) ou de la détection automatique du système (`system`), et `<html lang>` ainsi que le
  backend (`set_language`) suivent ce choix.
- `features/lan/lan.store.ts` : état, interfaces, options issues des paramètres, démarrage/arrêt/effacement, boucle en
  direct (cycle suivant 5 s après la fin du précédent), messages d’erreur.
- `features/lan/port-scan-dialog.ts` + `port-scan-logic.ts` : les N ports les plus courants, tous les ports ou une
  liste personnalisée (mêmes règles de validation que Rust) ; le menu « Scan de ports ▾ » avec progression et résultats
  se trouve dans `device-detail.ts`.
- `features/lan/scan-setup-dialog.ts` + `scan-setup-logic.ts` : interface avec nom, MAC, IP/masque, passerelle ;
  sous-plage De/À suivant les mêmes règles que Rust, plages enregistrées (enregistrer, supprimer, réinitialiser).
- Paramètres (`core/settings`) : thème, panneau de détails (ouvert, largeur), analyse au démarrage, interface,
  sous-plage, plages enregistrées, vérification des ports, type d’analyse (unique/en direct), scan de ports (mode,
  nombre, liste), ports appris, langue, colonnes masquées et vides, noms personnalisés/commentaires. `mergeSettings`
  corrige toute valeur inconnue.
