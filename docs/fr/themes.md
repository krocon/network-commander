> [English](../themes.md) · [Deutsch](../de/themes.md) · **[Français](themes.md)** · [Español](../es/themes.md) · [Polski](../pl/themes.md) · [Русский](../ru/themes.md)

# Thèmes de couleurs

Repris de log-commander (Prompt 020), adaptés au jeu de tokens de cette application.

## Structure

- `src/styles.scss` est l’unique source de vérité pour les couleurs. Les blocs `/* @theme dark */ … /* @end */` et
  `/* @theme light */ … /* @end */` définissent chaque token au format `#rrggbb`.
- `src/app/core/theme/tokens.ts` constitue le catalogue : un thème ne peut définir que les tokens qui y figurent.
- `src/app/core/theme/themes/*.json` regroupe les thèmes. `dark.json` et `light.json` reflètent les blocs de
  `styles.scss` (générés via `pnpm contrast -- --write-base`) ; tous les autres ne contiennent que les écarts par
  rapport à la base claire ou sombre correspondante.
- `ThemeService` applique ces écarts en ligne sur `<html>`, ainsi que `data-theme`, `color-scheme` et le cadre de
  fenêtre. Les thèmes sont chargés dans un chunk différé (lazy) ; `dark` et `light` ne nécessitent aucun chargement
  supplémentaire.

## Tokens

| Groupe | Tokens |
|---|---|
| Surfaces | `--bg-app`, `--bg-panel`, `--bg-raised`, `--bg-hover`, `--border` |
| Texte | `--text`, `--text-dim` |
| Accent et statut | `--accent`, `--accent-text`, `--danger`, `--ok`, `--warn`, `--info` |
| Sélection | `--row-selected` |
| Séparateur | `--splitter-bg`, `--splitter-grip`, `--splitter-hover-bg` |
| Polices | `--font-ui`, `--font-mono` |

Les états des appareils et des outils utilisent des alias en dehors des blocs : `--status-online` (`--ok`),
`--status-offline` (`--danger`), `--status-warning` (`--warn`), `--status-unknown` (`--text-dim`). L’état n’est jamais
transmis uniquement par la couleur, mais toujours accompagné d’un texte.

Le point d’état du ping dans la liste d’appareils utilise `--ok` et `--danger` ; les deux sont vérifiés sur `--bg-app`
en tant qu’éléments graphiques (3:1), et `--warn` l’est en plus comme texte (4,5:1), car les avertissements sont
affichés dans cette couleur.

## Ajouter un token

1. L’ajouter au format `#rrggbb` dans les deux blocs `@theme` de `styles.scss`.
2. L’inscrire dans le catalogue de `tokens.ts`.
3. S’il porte du texte ou un contrôle d’interface : ajouter la paire dans `contrast-pairs.json` (4,5 pour le texte, 3
   pour les graphiques).
4. Exécuter `pnpm contrast -- --write-base`, puis `pnpm contrast`.

## Origine des thèmes

Les 15 thèmes qui complètent Sombre et Clair proviennent de log-commander (où ils étaient dérivés de files-and-folders
et editlicious, licence MIT) et ont été réduits au jeu de tokens ci-dessus ; `--warn` et `--info` proviennent de leurs
tokens `--lv-warn-fg` et `--lv-debug-fg`.
