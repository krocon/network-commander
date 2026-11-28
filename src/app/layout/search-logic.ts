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

/** A stored record found by the backend (`global_search`). */
export interface SearchHit {
  readonly kind: string;
  readonly title: string;
  readonly detail: string;
  readonly id: number;
  readonly subId: string | null;
}

/** Groups of the backend hits, in the order they are shown. */
export const HIT_GROUPS: readonly (readonly [string, string])[] = [
  ['device', 'Geräte'],
  ['service', 'Dienste'],
  ['scan', 'Scans'],
  ['capture', 'Mitschnitte'],
  ['speedTest', 'Speed Tests'],
  ['zabbixHost', 'Zabbix-Hosts'],
];

export interface SearchGroup {
  readonly label: string;
  readonly entries: readonly SearchEntry[];
}

/** Modules and actions first, then the stored records by kind; each group at most `perGroup`. */
export function groupResults(
  local: readonly SearchEntry[],
  hits: readonly SearchHit[],
  perGroup = 25,
): SearchGroup[] {
  const groups: SearchGroup[] = [];
  if (local.length) groups.push({ label: 'Bereiche & Aktionen', entries: local });
  for (const [kind, label] of HIT_GROUPS) {
    const entries = hits
      .filter((h) => h.kind === kind)
      .slice(0, perGroup)
      .map((h) => ({
        id: `hit:${h.kind}:${h.id}:${h.subId ?? ''}`,
        label: h.title,
        keywords: '',
        hint: h.detail,
      }));
    if (entries.length) groups.push({ label, entries });
  }
  return groups;
}

/** All entries of the groups in display order (keyboard navigation runs over these). */
export function flatten(groups: readonly SearchGroup[]): SearchEntry[] {
  return groups.flatMap((g) => g.entries);
}

/** `hit:<kind>:<id>:<subId>` back into its parts; `null` for modules and actions. */
export function parseHitId(id: string): { kind: string; id: number; subId: string | null } | null {
  const m = /^hit:([A-Za-z]+):(\d+):(.*)$/.exec(id);
  if (!m) return null;
  return { kind: m[1], id: Number(m[2]), subId: m[3] || null };
}
