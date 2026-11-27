import { SearchEntry, moveIndex, searchEntries } from './search-logic';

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
});
