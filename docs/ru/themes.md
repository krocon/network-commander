> [English](../themes.md) · [Deutsch](../de/themes.md) · [Français](../fr/themes.md) · [Español](../es/themes.md) · [Polski](../pl/themes.md) · **[Русский](themes.md)**

# Цветовые схемы

Заимствованы из log-commander (там — Prompt 020) и адаптированы под набор токенов этого приложения.

## Устройство

- `src/styles.scss` — единственный источник цветов. Блоки `/* @theme dark */ … /* @end */` и
  `/* @theme light */ … /* @end */` задают каждый токен в формате `#rrggbb`.
- `src/app/core/theme/tokens.ts` — каталог токенов: схема вправе переопределять только перечисленные в нём токены.
- `src/app/core/theme/themes/*.json` — файлы схем. `dark.json` и `light.json` соответствуют блокам из `styles.scss`
  (генерируются командой `pnpm contrast -- --write-base`), а все остальные содержат только отличия от своей светлой или
  тёмной базы.
- `ThemeService` применяет эти отличия инлайн на элемент `<html>`, а также выставляет `data-theme`, `color-scheme` и
  оформление рамки окна. Схемы выделены в ленивый чанк (lazy chunk); `dark` и `light` не требуют дозагрузки.

## Токены

| Группа | Токены |
|---|---|
| Поверхности | `--bg-app`, `--bg-panel`, `--bg-raised`, `--bg-hover`, `--border` |
| Текст | `--text`, `--text-dim` |
| Акцент и статус | `--accent`, `--accent-text`, `--danger`, `--ok`, `--warn`, `--info` |
| Выделение | `--row-selected` |
| Разделитель | `--splitter-bg`, `--splitter-grip`, `--splitter-hover-bg` |
| Шрифты | `--font-ui`, `--font-mono` |

Состояния устройств и инструментов используют псевдонимы вне блоков тем: `--status-online` (`--ok`), `--status-offline`
(`--danger`), `--status-warning` (`--warn`), `--status-unknown` (`--text-dim`). Состояние никогда не передаётся только
цветом — всегда дублируется текстом.

Индикатор пинга в списке устройств использует `--ok` и `--danger`; оба проверены на контраст с `--bg-app` как
графические элементы (3:1), а `--warn` дополнительно проверен как текст (4,5:1), поскольку предупреждения выводятся этим
цветом.

## Добавление нового токена

1. Указать его в формате `#rrggbb` в обоих блоках `@theme` файла `styles.scss`.
2. Добавить в каталог `tokens.ts`.
3. Если токен используется для текста или элемента управления, добавить пару в `contrast-pairs.json` (4,5 для текста,
   3 для графики).
4. Выполнить `pnpm contrast -- --write-base`, затем `pnpm contrast`.

## Происхождение схем

15 схем помимо Тёмной и Светлой взяты из log-commander (где они были получены из files-and-folders и editlicious,
лицензия MIT) и сведены к набору токенов выше; `--warn` и `--info` взяты из их `--lv-warn-fg` и `--lv-debug-fg`.
