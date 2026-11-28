/**
 * The catalog of scheme tokens: every token a scheme may set, with group, German name and kind.
 * The colour tokens are exactly those of the `@theme` blocks in `src/styles.scss` (test). Only catalog tokens
 * ever reach `<html>`.
 */
export type TokenKind = 'color' | 'font';

export interface TokenDef {
  readonly name: string;
  readonly group: string;
  readonly label: string;
  readonly kind: TokenKind;
}

const EIGHT = [1, 2, 3, 4, 5, 6, 7, 8] as const;

function group(name: string, entries: readonly (readonly [string, string])[]): TokenDef[] {
  return entries.map(([token, label]) => ({
    name: `--${token}`,
    group: name,
    label,
    kind: 'color',
  }));
}

export const TOKENS: readonly TokenDef[] = [
  ...group('Flächen', [
    ['bg-app', 'Hintergrund'],
    ['bg-panel', 'Leisten und Dialoge'],
    ['bg-raised', 'Eingaben und Menüs'],
    ['bg-hover', 'Hover'],
    ['border', 'Linien'],
  ]),
  ...group('Text', [
    ['text', 'Text'],
    ['text-dim', 'Gedämpfter Text'],
  ]),
  ...group('Akzent und Status', [
    ['accent', 'Akzent'],
    ['accent-text', 'Text auf Akzent'],
    ['danger', 'Fehler / Offline'],
    ['ok', 'Erfolg / Online'],
    ['warn', 'Warnung'],
    ['info', 'Hinweis'],
  ]),
  ...group('Auswahl', [['row-selected', 'Gewählte Zeile']]),
  ...group('Splitter', [
    ['splitter-bg', 'Leiste'],
    ['splitter-grip', 'Griff'],
    ['splitter-hover-bg', 'Leiste beim Ziehen'],
  ]),
  ...group('Diagramme', [
    ...EIGHT.map((i) => [`chart-${i}`, `Reihe ${i}`] as const),
    ['chart-grid', 'Gitterlinien'],
  ]),
  ...group('Protokolle', [
    ['proto-tcp', 'TCP'],
    ['proto-udp', 'UDP'],
    ['proto-dns', 'DNS'],
    ['proto-http', 'HTTP'],
    ['proto-tls', 'TLS'],
    ['proto-arp', 'ARP'],
    ['proto-icmp', 'ICMP'],
    ['proto-err', 'Fehler / Expert'],
  ]),
  { name: '--font-ui', group: 'Schrift', label: 'Oberfläche', kind: 'font' },
  { name: '--font-mono', group: 'Schrift', label: 'Monospace', kind: 'font' },
];

export const TOKEN_NAMES: ReadonlySet<string> = new Set(TOKENS.map((t) => t.name));

const BY_NAME = new Map(TOKENS.map((t) => [t.name, t]));

export function tokenDef(name: string): TokenDef | undefined {
  return BY_NAME.get(name);
}
