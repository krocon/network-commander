> **[English](themes.md)** · [Deutsch](de/themes.md) · [Français](fr/themes.md) · [Español](es/themes.md) · [Polski](pl/themes.md) · [Русский](ru/themes.md)

# Colour Schemes

Adopted from log-commander (Prompt 020 there), tailored to this app's token set.

## Structure

- `src/styles.scss` is the single source of truth for colours. The `/* @theme dark */ … /* @end */` and
  `/* @theme light */ … /* @end */` blocks define every token as `#rrggbb`.
- `src/app/core/theme/tokens.ts` is the token catalogue: a scheme may only set tokens listed there.
- `src/app/core/theme/themes/*.json` contains the schemes. `dark.json` and `light.json` mirror the blocks from
  `styles.scss` (generated with `pnpm contrast -- --write-base`); all other schemes contain only the overrides relative
  to their light or dark base.
- `ThemeService` applies those overrides inline on `<html>`, along with `data-theme`, `color-scheme`, and the window
  chrome. Schemes live in a lazy chunk; `dark` and `light` require no extra load.

## Tokens

| Group | Tokens |
|---|---|
| Surfaces | `--bg-app`, `--bg-panel`, `--bg-raised`, `--bg-hover`, `--border` |
| Text | `--text`, `--text-dim` |
| Accent & Status | `--accent`, `--accent-text`, `--danger`, `--ok`, `--warn`, `--info` |
| Selection | `--row-selected` |
| Splitter | `--splitter-bg`, `--splitter-grip`, `--splitter-hover-bg` |
| Typography | `--font-ui`, `--font-mono` |

Device and tool states use aliases defined outside the theme blocks: `--status-online` (`--ok`), `--status-offline`
(`--danger`), `--status-warning` (`--warn`), `--status-unknown` (`--text-dim`). State is never communicated through
colour alone, always accompanied by text.

The ping indicator dot in the device list uses `--ok` and `--danger`; both are checked against `--bg-app` as graphical
objects (3:1), and `--warn` is additionally checked as text (4.5:1) because warning notices are rendered in that colour.

## Adding a New Token

1. Add it as `#rrggbb` to both `@theme` blocks in `styles.scss`.
2. Register it in the catalogue in `tokens.ts`.
3. Wherever it carries text or a UI control, add the foreground/background pair to `contrast-pairs.json` (4.5 for text,
   3 for graphics).
4. Run `pnpm contrast -- --write-base`, then `pnpm contrast`.

## Origin of the Schemes

The 15 schemes alongside Dark and Light originate from log-commander (derived there from files-and-folders and
editlicious, MIT) and were trimmed down to the token set above; `--warn` and `--info` come from their `--lv-warn-fg`
and `--lv-debug-fg` tokens.
