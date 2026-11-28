/** Pure logic of `app-data-table`: visible columns, the quick filter and exports. */

export interface ColumnLike<T> {
  readonly property: keyof T & string;
  readonly label: string;
}

/** A cell value as text: nothing for null, arrays joined. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(cellText).join(', ');
  return String(value);
}

/** The columns not in `hidden`; never none: the first stays when all would be hidden. */
export function visibleColumns<C extends { readonly property: string }>(
  columns: readonly C[],
  hidden: ReadonlySet<string>,
): C[] {
  const visible = columns.filter((c) => !hidden.has(c.property));
  return visible.length > 0 ? visible : columns.slice(0, 1);
}

/** `hidden` with `property` switched; the last visible column cannot be hidden. */
export function toggleColumn<C extends { readonly property: string }>(
  columns: readonly C[],
  hidden: ReadonlySet<string>,
  property: string,
): Set<string> {
  const next = new Set(hidden);
  if (next.has(property)) next.delete(property);
  else if (columns.filter((c) => !next.has(c.property)).length > 1) next.add(property);
  return next;
}

/**
 * Rows whose visible cells hold every word of `query` (case-insensitive, words in any column).
 * An empty query keeps all rows.
 */
export function filterRows<T extends object>(
  rows: readonly T[],
  columns: readonly ColumnLike<T>[],
  query: string,
): readonly T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((row) => {
    const text = columns
      .map((c) => cellText(row[c.property]))
      .join('\u0000')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/**
 * A value as a CSV field (RFC 4180). Values that a spreadsheet would run as a formula (`=`, `+`,
 * `-`, `@`, tab, CR at the start) get a leading `'`: exported host names and banners come from the
 * network and must not become formulas.
 */
export function csvField(value: unknown): string {
  let text = cellText(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv<T extends object>(
  rows: readonly T[],
  columns: readonly ColumnLike<T>[],
): string {
  const lines = [columns.map((c) => csvField(c.label)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => csvField(row[c.property])).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** The rows with the given columns only, keyed by property, as pretty JSON. */
export function toJson<T extends object>(
  rows: readonly T[],
  columns: readonly ColumnLike<T>[],
): string {
  const out = rows.map((row) =>
    Object.fromEntries(columns.map((c) => [c.property, row[c.property] ?? null])),
  );
  return JSON.stringify(out, null, 2) + '\n';
}

/** A file name from a label: letters, digits, `-` and `_`, with the date. */
export function exportFileName(base: string, extension: string, now: Date): string {
  const safe =
    base
      .normalize('NFKD')
      .replace(/[^\w-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'export';
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return `${safe}-${stamp}.${extension}`;
}
