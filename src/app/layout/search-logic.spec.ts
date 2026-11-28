import {
  SearchEntry,
  flatten,
  groupResults,
  moveIndex,
  parseHitId,
  searchEntries,
} from './search-logic';

const entry = (id: string, label: string, keywords = ''): SearchEntry => ({
  id,
  label,
  keywords,
  hint: '',
});

const ENTRIES = [
  entry('a', 'Network Scanner', 'nmap ports geräte'),
  entry('b', 'Speed Test', 'iperf3 durchsatz'),
  entry('c', 'Scan-Verlauf', 'reports'),
  entry('d', 'Network Monitoring', 'zabbix überwachung'),
];

describe('search logic', () => {
  it('finds nothing for an empty query', () => {
    expect(searchEntries('  ', ENTRIES)).toEqual([]);
  });

  it('matches labels and keywords, every word, without case and accents', () => {
    expect(searchEntries('NMAP', ENTRIES).map((e) => e.id)).toEqual(['a']);
    expect(searchEntries('uberwachung', ENTRIES).map((e) => e.id)).toEqual(['d']);
    expect(searchEntries('network mon', ENTRIES).map((e) => e.id)).toEqual(['d']);
    expect(searchEntries('network xyz', ENTRIES)).toEqual([]);
  });

  it('puts labels that start with the query first, keyword hits last', () => {
    expect(searchEntries('scan', ENTRIES).map((e) => e.id)).toEqual(['c', 'a']);
    expect(searchEntries('s', [entry('k', 'Other', 'speed'), ...ENTRIES]).at(-1)?.id).toBe('k');
    expect(searchEntries('e', ENTRIES, 2)).toHaveLength(2);
  });

  it('moves through a list and wraps around', () => {
    expect(moveIndex(0, 1, 3)).toBe(1);
    expect(moveIndex(2, 1, 3)).toBe(0);
    expect(moveIndex(0, -1, 3)).toBe(2);
    expect(moveIndex(-1, 1, 3)).toBe(0);
    expect(moveIndex(0, 1, 0)).toBe(-1);
  });

  it('puts modules first and stored records by kind, at most 25 per group', () => {
    const hits = [
      { kind: 'scan', title: 'LAN', detail: 'Scan #1', id: 1, subId: null },
      { kind: 'device', title: 'nas (10.0.0.5)', detail: 'Synology', id: 2, subId: '9' },
      ...Array.from({ length: 30 }, (_, i) => ({
        kind: 'capture',
        title: `dump ${i}`,
        detail: '',
        id: i,
        subId: null,
      })),
      { kind: 'unknown', title: 'x', detail: '', id: 1, subId: null },
    ];
    const groups = groupResults([ENTRIES[0]], hits);
    expect(groups.map((g) => g.label)).toEqual([
      'Bereiche & Aktionen',
      'Geräte',
      'Scans',
      'Mitschnitte',
    ]);
    expect(groups[3].entries.length).toBe(25);
    const flat = flatten(groups);
    expect(flat[1].id).toBe('hit:device:2:9');
    expect(flat[1].hint).toBe('Synology');
    expect(groupResults([], [])).toEqual([]);
  });

  it('reads the parts of a hit id back', () => {
    expect(parseHitId('hit:device:2:9')).toEqual({ kind: 'device', id: 2, subId: '9' });
    expect(parseHitId('hit:scan:3:')).toEqual({ kind: 'scan', id: 3, subId: null });
    expect(parseHitId('nav:speed-test')).toBeNull();
  });
});
