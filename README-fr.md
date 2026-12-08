> [English](README.md) · [Deutsch](README-de.md) · **[Français](README-fr.md)** · [Español](README-es.md) · [Polski](README-pl.md) · [Русский](README-ru.md)

# Network Commander

Un scanner LAN rapide et simple pour ordinateur de bureau : un clic, et en quelques secondes tous les appareils du
réseau local s’affichent dans une liste — avec adresses IPv4 et IPv6, adresse MAC, fabricant, noms d’hôte et état du
ping. Conçu avec Tauri 2 + Angular 22 + Rust, sans droits root, sans outil externe et sans cloud.

## Fonctionnalités

- **Analyse en quelques secondes** : envoi de requêtes ICMP Echo à chaque adresse du réseau (trois passages pour les
  appareils silencieux), en parallèle de la lecture de la table ARP du système — même les appareils dont le pare-feu
  ignore le ping apparaissent. Un `/24` prend environ 4 s.
- **Noms issus de trois sources** : DNS inversé auprès du routeur (qui connaît ses baux DHCP), mDNS inversé directement
  auprès de l’appareil (Bonjour : iPhone, Mac, Shelly, Sonos …) et NetBIOS (Windows, NAS, Samba) avec groupe de
  travail.
- **Fabricant** résolu localement depuis les registres IEEE (MA-L, MA-M, MA-S) ; les adresses MAC privées (aléatoires)
  sont signalées comme telles.
- **IPv6** : ICMPv6 Echo vers tous les nœuds du lien (`ff02::1`), la table NDP associe les adresses aux appareils ;
  adresses locales et globales dans des colonnes distinctes. Les appareils uniquement IPv6 apparaissent également.
- **Ports TCP ouverts** (22 ports courants : SSH, HTTP(S), SMB, imprimantes, AirPlay, Proxmox …), désactivable.
- **Scan de ports d’un appareil** depuis le panneau de détails (`⌘T`, configurer avec `⌘G`) : les N ports TCP les plus
  courants (classement issu de Nmap), tous les 65 535 ports (environ 3,5 minutes) ou une liste personnalisée telle que
  `80, 443, 1000-1100`, avec progression et arrêt. L’application mémorise les ports trouvés (« ports appris ») : chaque
  analyse les vérifie avec les ports courants et « les N plus courants » les inclut ; ils peuvent être oubliés dans les
  Paramètres.
- **Analyse unique ou analyse en direct** (menu du bouton de démarrage) : l’analyse en direct se répète, la liste reste
  en place, seules les cellules modifiées sont réécrites avec un bref surlignage ; la colonne « Modifié » indique quand.
- **Boîte de dialogue d’analyse** (« Plage ») : interface avec nom, MAC, IP/masque et passerelle ; sous-plage De/À,
  enregistrement et réutilisation de plages.
- Colonnes inspirées de LanScan : Adresse IPv4, IPv6 locale/globale, Adresse MAC, Nom d’hôte, Ping, Fabricant, Nom DNS,
  Nom mDNS, Nom SMB, Domaine SMB, Ports TCP, Commentaires.
- **Détails** à droite : toutes les adresses et tous les noms de l’appareil sélectionné, son rôle (Routeur, Cet
  ordinateur) et le réseau analysé.
- **Noms personnalisés et commentaires** par appareil (enregistrés par adresse MAC, ils survivent aux changements DHCP).
- Les colonnes vides pour tous les appareils sont masquées automatiquement (désactivable).
- **Six langues** (français, anglais, allemand, espagnol, polonais, russe) : détection automatique de la langue du
  système (`system`) ou sélection fixe dans les Paramètres (`de`, `en`, `fr`, `es`, `pl`, `ru`).
- Recherche sur tous les noms et adresses, export CSV, choix des colonnes, 17 thèmes de couleurs, raccourcis clavier.
- Analyse automatique au démarrage (désactivable).

Sans sous-plage choisie, le réseau de l’interface est analysé en entier jusqu’à `/22`, et pour les réseaux plus grands
sur le `/24` entourant l’adresse locale ; une sous-plage compte au maximum 1 024 adresses.
Toutes les requêtes restent strictement dans le réseau local.

## Plateformes

L’analyse fonctionne pour l’instant sous **macOS**. Lors de la première analyse, macOS demande l’autorisation
« Réseau local » ; sans elle, le système ne divulgue pas la table ARP (les adresses MAC et fabricants manquent alors —
l’application vous en avertit). L’autorisation peut être accordée par la suite dans Réglages Système → Confidentialité
et sécurité → Réseau local. Sans elle, seuls le routeur et votre propre Mac répondent. Les paquets compilés localement
sont signés *ad hoc* : macOS redemande l’autorisation après chaque nouvelle compilation.

## Développement

Prérequis : Node ≥ 22, pnpm 12, Rust stable.

| Usage | Commande |
|---|---|
| Démarrer l’application | `pnpm tauri:dev` |
| Interface seule dans le navigateur (sans analyse) | `pnpm start` |
| Toutes les vérifications | `pnpm check` |
| Test d’analyse réelle | `cargo test --manifest-path src-tauri/Cargo.toml --lib real_scan -- --ignored --nocapture` |
| Compilation macOS | `pnpm tauri:build:mac` |

Architecture et choix de conception : [docs/fr/architecture.md](docs/fr/architecture.md), thèmes de couleurs : [docs/fr/themes.md](docs/fr/themes.md), méthode de travail : [CLAUDE.md](CLAUDE.md).

## Licence

MIT — pour les logiciels tiers, voir [NOTICE.md](NOTICE.md).
