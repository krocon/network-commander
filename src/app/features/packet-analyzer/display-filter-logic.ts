/** Pure logic of the display filter bar: the word at the cursor, suggestions and the history. */

export const OPERATORS = [
  '==',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
  'contains',
  'matches',
  'in',
  '&&',
  '||',
  '!',
  'and',
  'or',
  'not',
];

/** Filters of the specification and common ones, as quick suggestions. */
export const EXAMPLES: readonly { filter: string; label: string }[] = [
  { filter: 'tcp', label: 'TCP' },
  { filter: 'udp', label: 'UDP' },
  { filter: 'dns', label: 'DNS' },
  { filter: 'http', label: 'HTTP' },
  { filter: 'tls', label: 'TLS' },
  { filter: 'arp', label: 'ARP' },
  { filter: 'icmp || icmpv6', label: 'ICMP' },
  { filter: 'ip.addr == 192.168.1.1', label: 'Adresse' },
  { filter: 'tcp.port == 443', label: 'Port 443' },
  { filter: 'dns.qry.name contains "example"', label: 'DNS-Name' },
  { filter: 'tcp.analysis.retransmission', label: 'Retransmissions' },
  { filter: 'tcp.flags.reset == 1', label: 'TCP-Resets' },
];

export const MAX_HISTORY = 20;

export interface Token {
  readonly start: number;
  readonly end: number;
  readonly word: string;
}

const WORD = /[A-Za-z0-9_.-]/;

/** The field-like word around the cursor (letters, digits, `_`, `.`, `-`). */
export function tokenAt(text: string, cursor: number): Token {
  let start = Math.min(cursor, text.length);
  let end = start;
  while (start > 0 && WORD.test(text[start - 1])) start--;
  while (end < text.length && WORD.test(text[end])) end++;
  return { start, end, word: text.slice(start, end) };
}

/** The text with the token replaced, and the cursor after it. */
export function replaceToken(
  text: string,
  token: Token,
  value: string,
): { text: string; cursor: number } {
  const before = text.slice(0, token.start);
  const after = text.slice(token.end);
  const spaced = after.startsWith(' ') || after === '' ? value : `${value} `;
  return { text: before + spaced + after, cursor: before.length + value.length };
}

/** A word that can be completed: starts with a letter, is no operator and no number. */
export function completable(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(word) && !OPERATORS.includes(word);
}

/** `filter` on top of the history, without repeats, at most 20. */
export function remember(history: readonly string[], filter: string): string[] {
  const f = filter.trim();
  if (!f) return [...history];
  return [f, ...history.filter((h) => h !== f)].slice(0, MAX_HISTORY);
}

/** A value as it goes into a filter: numbers and addresses plain, text quoted. */
export function filterValue(value: string): string {
  if (/^-?\d+(\.\d+)?$/.test(value)) return value;
  if (/^[0-9a-fA-F:.]+$/.test(value) && (value.includes('.') || value.includes(':'))) return value;
  if (/^0x[0-9a-fA-F]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** `field == value`, `field != value` or the filter joined with `&&` / `||`. */
export function fieldFilter(field: string, value: string | null, op: '==' | '!=' = '=='): string {
  return value === null || value === '' ? field : `${field} ${op} ${filterValue(value)}`;
}

export function combine(current: string, next: string, join: '&&' | '||'): string {
  const c = current.trim();
  return c ? `(${c}) ${join} ${next}` : next;
}
