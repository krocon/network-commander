import { de } from '../../core/i18n/messages.de';
import { en } from '../../core/i18n/messages.en';
import { IDLE_PORT_SCAN } from '../../core/models/models';
import { DEFAULT_PORT_SCAN, PORT_TOP_MAX } from '../../core/settings/settings.models';
import {
  MAX_LIST_ENTRIES,
  parsePortList,
  portProgress,
  portProgressText,
  portScanError,
  portScanSpec,
  portScanSummary,
} from './port-scan-logic';

describe('parsePortList', () => {
  it('reads ports and ranges, sorted and each once (like the backend)', () => {
    expect(parsePortList('443, 80; 79-81\n22 80', de)).toEqual([22, 79, 80, 81, 443]);
    expect(parsePortList('65535', de)).toEqual([65535]);
  });

  it('says what is wrong', () => {
    expect(parsePortList(' , ', de)).toBe('keine Ports angegeben');
    expect(parsePortList('0', de)).toBe('„0“ ist kein Port (1–65535)');
    expect(parsePortList('65536', de)).toBe('„65536“ ist kein Port (1–65535)');
    expect(parsePortList('http', de)).toBe('„http“ ist kein Port (1–65535)');
    expect(parsePortList('90-80', de)).toBe('„90-80“: Anfang nach Ende');
    expect(parsePortList('80-x', de)).toBe('„x“ ist kein Port (1–65535)');
    const many = Array.from({ length: MAX_LIST_ENTRIES + 1 }, (_, i) => i + 1).join(',');
    expect(parsePortList(many, de)).toBe(`höchstens ${MAX_LIST_ENTRIES} Einträge`);
  });
});

describe('port scan setting', () => {
  it('checks the count and the list', () => {
    expect(portScanError(DEFAULT_PORT_SCAN, de)).toBeNull();
    expect(portScanError({ ...DEFAULT_PORT_SCAN, top: 0 }, de)).toBe(`1 bis ${PORT_TOP_MAX} Ports`);
    expect(portScanError({ ...DEFAULT_PORT_SCAN, top: NaN }, de)).not.toBeNull();
    expect(portScanError({ ...DEFAULT_PORT_SCAN, kind: 'all', top: 0 }, de)).toBeNull();
    expect(portScanError({ ...DEFAULT_PORT_SCAN, kind: 'list', list: '' }, de)).toBe(
      'keine Ports angegeben',
    );
  });

  it('gives the backend only what the kind needs, and reads well', () => {
    expect(portScanSpec(DEFAULT_PORT_SCAN, [111, 3128])).toEqual({
      kind: 'common',
      top: 1000,
      extra: [111, 3128],
    });
    expect(portScanSpec({ ...DEFAULT_PORT_SCAN, kind: 'all' }, [111])).toEqual({ kind: 'all' });
    expect(portScanSpec({ ...DEFAULT_PORT_SCAN, kind: 'list' }, [111])).toEqual({
      kind: 'list',
      list: '80, 443, 1000-1100',
    });
    expect(portScanSummary(DEFAULT_PORT_SCAN, de)).toBe('die 1000 häufigsten Ports');
    expect(portScanSummary({ ...DEFAULT_PORT_SCAN, top: 1 }, de)).toBe('der häufigste Port');
    expect(portScanSummary({ ...DEFAULT_PORT_SCAN, kind: 'all' }, de)).toBe('alle 65535 Ports');
    expect(portScanSummary(DEFAULT_PORT_SCAN, de, 2)).toBe(
      'die 1000 häufigsten Ports und 2 gelernte',
    );
    expect(portScanSummary(DEFAULT_PORT_SCAN, en, 1)).toBe(
      'the 1000 most common ports and one learned',
    );
    expect(portScanSummary({ ...DEFAULT_PORT_SCAN, kind: 'all' }, de, 2)).toBe('alle 65535 Ports');
  });

  it('shows the progress', () => {
    const scan = { ...IDLE_PORT_SCAN, total: 4000, done: 1000 };
    expect(portProgress(scan)).toBe(0.25);
    expect(portProgress(IDLE_PORT_SCAN)).toBe(0);
    expect(portProgressText(scan, de)).toBe('1.000 von 4.000 Ports');
  });
});
