import {
  DEFAULT_PORT_SCAN,
  DEFAULT_SETTINGS,
  LEARNED_PORTS_MAX,
  PORT_TOP_MAX,
  cleanLabel,
  labelMap,
  learnPorts,
  mergeSettings,
} from './settings.models';

describe('mergeSettings', () => {
  it('gives the defaults for nothing and for nonsense', () => {
    for (const saved of [null, undefined, 'x', 7, [], [1]]) {
      expect(mergeSettings(saved)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('keeps valid values and repairs broken ones one by one', () => {
    const merged = mergeSettings({
      themeSelection: { mode: 'fixed', theme: 'amber', light: 'LIGHT!', dark: 'matrix' },
      detailsOpen: 'yes',
      detailsWidth: 9999,
      scanOnStart: false,
      scanInterface: 'en0; rm -rf',
      hiddenColumns: ['vendor', 3, ''],
      // settings of the old suite are dropped
      processPanelOpen: true,
      unknown: 1,
    });
    expect(merged).toEqual({
      themeSelection: { mode: 'fixed', theme: 'amber', light: 'light', dark: 'matrix' },
      language: 'system',
      detailsOpen: true,
      detailsWidth: 640,
      scanOnStart: false,
      scanInterface: null,
      scanRange: null,
      savedRanges: [],
      scanPorts: true,
      scanMode: 'once',
      portScan: DEFAULT_PORT_SCAN,
      learnedPorts: [],
      hiddenColumns: ['vendor'],
      hideEmptyColumns: true,
      deviceLabels: {},
    });
    expect(mergeSettings({ detailsWidth: NaN }).detailsWidth).toBe(360);
    expect(mergeSettings({ detailsWidth: 10.4 }).detailsWidth).toBe(260);
    expect(mergeSettings({ scanInterface: 'en7' }).scanInterface).toBe('en7');
  });

  it('keeps ranges of two IPv4 addresses, each saved range once', () => {
    const range = { first: '192.168.178.1', last: '192.168.178.100' };
    expect(mergeSettings({ scanRange: range }).scanRange).toEqual(range);
    expect(mergeSettings({ scanRange: { first: '1.2.3', last: '1.2.3.4' } }).scanRange).toBeNull();
    expect(
      mergeSettings({ scanRange: { first: '1.2.3.256', last: '1.2.3.4' } }).scanRange,
    ).toBeNull();
    expect(mergeSettings({ savedRanges: [range, range, 'x', { first: 1 }] }).savedRanges).toEqual([
      range,
    ]);
    expect(mergeSettings({ scanMode: 'live' }).scanMode).toBe('live');
    expect(mergeSettings({ scanMode: 'often' }).scanMode).toBe('once');
  });

  it('cleans the names and comments of devices', () => {
    expect(
      labelMap({
        'AA:BB:CC:00:11:22': { name: '  NAS  ', comment: '' },
        '192.168.1.9': { comment: 'Keller' },
        empty: { name: '   ' },
        broken: 'x',
        ['k'.repeat(65)]: { name: 'too long a key' },
      }),
    ).toEqual({
      'AA:BB:CC:00:11:22': { name: 'NAS' },
      '192.168.1.9': { comment: 'Keller' },
    });
    expect(labelMap([{ name: 'x' }])).toEqual({});
    expect(cleanLabel({ name: 'n'.repeat(200) })?.name).toHaveLength(100);
    expect(cleanLabel(null)).toBeNull();
  });

  it('keeps the port scan choice and repairs it', () => {
    expect(mergeSettings({}).portScan).toEqual(DEFAULT_PORT_SCAN);
    expect(mergeSettings({ portScan: { kind: 'list', top: 99999, list: '22' } }).portScan).toEqual({
      kind: 'list',
      top: PORT_TOP_MAX,
      list: '22',
    });
    expect(mergeSettings({ portScan: { kind: 'x', top: 0.2, list: 5 } }).portScan).toEqual({
      ...DEFAULT_PORT_SCAN,
      top: 1,
    });
    expect(mergeSettings({ portScan: 'all' }).portScan).toEqual(DEFAULT_PORT_SCAN);
  });

  it('keeps the language choice', () => {
    expect(mergeSettings({}).language).toBe('system');
    for (const lang of ['de', 'en', 'fr', 'es', 'pl', 'ru'] as const) {
      expect(mergeSettings({ language: lang }).language).toBe(lang);
    }
    expect(mergeSettings({ language: 'ja' }).language).toBe('system');
  });

  it('keeps learned ports clean and learns only new ones', () => {
    expect(
      mergeSettings({ learnedPorts: [3128, 111, 111, 0, 70000, 1.5, 'x'] }).learnedPorts,
    ).toEqual([111, 3128]);
    const known = [22, 111];
    expect(learnPorts(known, [22])).toBe(known);
    expect(learnPorts(known, [3128, 8006, 22])).toEqual([22, 111, 3128, 8006]);
    const full = Array.from({ length: LEARNED_PORTS_MAX }, (_, i) => i + 1);
    expect(learnPorts(full, [60000])).toBe(full);
  });
});
