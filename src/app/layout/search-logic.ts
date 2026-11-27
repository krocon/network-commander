/** Pure logic of the global search: which entries match a query, best first. */

export interface SearchEntry {
  readonly id: string;
  readonly label: string;
  /** Words that also find the entry (tool names, German terms). */
  readonly keywords: string;
  /** Shown dimmed next to the label. */
  readonly hint: string;
}

const normalise = (text: string) => text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Entries whose label or keywords contain every word of the query (case and accents ignored).
 * Order: label starts with the query, label contains it, keywords only; ties keep their order.
 */
export function searchEntries(
  query: string,
  entries: readonly SearchEntry[],
  limit = 8,
): SearchEntry[] {
  const words = normalise(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const whole = words.join(' ');
  const ranked: { entry: SearchEntry; rank: number; index: number }[] = [];
  entries.forEach((entry, index) => {
    const label = normalise(entry.label);
    const all = `${label} ${normalise(entry.keywords)}`;
    if (!words.every((w) => all.includes(w))) return;
    const rank = label.startsWith(whole) ? 0 : words.every((w) => label.includes(w)) ? 1 : 2;
    ranked.push({ entry, rank, index });
  });
  return ranked
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((r) => r.entry);
}

/** The index after moving by `step` in a list of `count` entries, wrapping around. */
export function moveIndex(current: number, step: number, count: number): number {
  if (count <= 0) return -1;
  return (((current + step) % count) + count) % count;
}
