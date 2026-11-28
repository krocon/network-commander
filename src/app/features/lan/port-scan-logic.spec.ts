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
    expect(parsePortList('443, 80; 79-81\n22 80')).toEqual([22, 79, 80, 81, 443]);
    expect(parsePortList('65535')).toEqual([65535]);
  });

  it('says what is wrong', () => {
    expect(parsePortList(' , ')).toBe('keine Ports angegeben');
    expect(parsePortList('0')).toBe('„0“ ist kein Port (1–65535)');
    expect(parsePortList('65536')).toBe('„65536“ ist kein Port (1–65535)');
    expect(parsePortList('http')).toBe('„http“ ist kein Port (1–65535)');
    expect(parsePortList('90-80')).toBe('„90-80“: Anfang nach Ende');
    expect(parsePortList('80-x')).toBe('„x“ ist kein Port (1–65535)');
    const many = Array.from({ length: MAX_LIST_ENTRIES + 1 }, (_, i) => i + 1).join(',');
    expect(parsePortList(many)).toBe(`höchstens ${MAX_LIST_ENTRIES} Einträge`);
  });
});

describe('port scan setting', () => {
  it('checks the count and the list', () => {
    expect(portScanError(DEFAULT_PORT_SCAN)).toBeNull();
    expect(portScanError({ ...DEFAULT_PORT_SCAN, top: 0 })).toBe(`1 bis ${PORT_TOP_MAX} Ports`);
    expect(portScanError({ ...DEFAULT_PORT_SCAN, top: NaN })).not.toBeNull();
    expect(portScanError({ ...DEFAULT_PORT_SCAN, kind: 'all', top: 0 })).toBeNull();
    expect(portScanError({ ...DEFAULT_PORT_SCAN, kind: 'list', list: '' })).toBe(
      'keine Ports angegeben',
    );
  });

  it('gives the backend only what the kind needs, and reads well', () => {
    expect(portScanSpec(DEFAULT_PORT_SCAN)).toEqual({ kind: 'common', top: 1000 });
    expect(portScanSpec({ ...DEFAULT_PORT_SCAN, kind: 'all' })).toEqual({ kind: 'all' });
    expect(portScanSpec({ ...DEFAULT_PORT_SCAN, kind: 'list' })).toEqual({
      kind: 'list',
      list: '80, 443, 1000-1100',
    });
    expect(portScanSummary(DEFAULT_PORT_SCAN)).toBe('die 1000 häufigsten Ports');
    expect(portScanSummary({ ...DEFAULT_PORT_SCAN, top: 1 })).toBe('der häufigste Port');
    expect(portScanSummary({ ...DEFAULT_PORT_SCAN, kind: 'all' })).toBe('alle 65535 Ports');
  });

  it('shows the progress', () => {
    const scan = { ...IDLE_PORT_SCAN, total: 4000, done: 1000 };
    expect(portProgress(scan)).toBe(0.25);
    expect(portProgress(IDLE_PORT_SCAN)).toBe(0);
    expect(portProgressText(scan)).toBe('1.000 von 4.000 Ports');
  });
});
