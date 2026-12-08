> [English](../themes.md) · [Deutsch](../de/themes.md) · [Français](../fr/themes.md) · **[Español](themes.md)** · [Polski](../pl/themes.md) · [Русский](../ru/themes.md)

# Esquemas de color

Tomados de log-commander (allí Prompt 020) y adaptados al conjunto de tokens de esta aplicación.

## Estructura

- `src/styles.scss` es el único lugar donde se definen colores. Los bloques `/* @theme dark */ … /* @end */` y
  `/* @theme light */ … /* @end */` definen cada token como `#rrggbb`.
- `src/app/core/theme/tokens.ts` es el catálogo: un esquema solo puede establecer tokens incluidos en él.
- `src/app/core/theme/themes/*.json` contiene los esquemas. `dark.json` y `light.json` proceden de los bloques de
  `styles.scss` (generados con `pnpm contrast -- --write-base`); todos los demás solo contienen las diferencias respecto
  a su base clara u oscura.
- `ThemeService` aplica esas diferencias en línea sobre `<html>`, además de `data-theme`, `color-scheme` y el marco de
  la ventana. Los esquemas se cargan en un chunk diferido (*lazy*); `dark` y `light` no requieren carga adicional.

## Tokens

| Grupo | Tokens |
|---|---|
| Superficies | `--bg-app`, `--bg-panel`, `--bg-raised`, `--bg-hover`, `--border` |
| Texto | `--text`, `--text-dim` |
| Acento y estado | `--accent`, `--accent-text`, `--danger`, `--ok`, `--warn`, `--info` |
| Selección | `--row-selected` |
| Separador | `--splitter-bg`, `--splitter-grip`, `--splitter-hover-bg` |
| Tipografía | `--font-ui`, `--font-mono` |

Los estados de dispositivos y herramientas emplean alias fuera de los bloques: `--status-online` (`--ok`),
`--status-offline` (`--danger`), `--status-warning` (`--warn`), `--status-unknown` (`--text-dim`). El estado nunca se
comunica solo mediante el color, siempre también mediante texto.

El indicador de ping de la lista de dispositivos usa `--ok` y `--danger`; ambos se verifican frente a `--bg-app` como
elementos gráficos (3:1), y `--warn` además como texto (4,5:1), ya que los avisos se escriben en ese color.

## Añadir un nuevo token

1. Registrarlo como `#rrggbb` en ambos bloques `@theme` de `styles.scss`.
2. Incorporarlo al catálogo en `tokens.ts`.
3. Si lleva texto o un control interactivo, añadir el par en `contrast-pairs.json` (4,5 para texto, 3 para gráficos).
4. Ejecutar `pnpm contrast -- --write-base` y después `pnpm contrast`.

## Origen de los esquemas

Los 15 esquemas adicionales a Oscuro y Claro proceden de log-commander (derivados allí de files-and-folders y
editlicious, MIT) y se redujeron al conjunto de tokens anterior; `--warn` e `--info` provienen de sus tokens
`--lv-warn-fg` y `--lv-debug-fg`.
