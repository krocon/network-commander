import { describe, expect, it } from 'vitest';
import { scanSummary } from '../../../testing/fake-backend-api';
import { ScanDiff } from '../../core/models/scanner.models';
import { defaultPair, diffCounts, diffEntries } from './scan-diff-logic';

const diff: ScanDiff = {
  scanA: scanSummary(1),
  scanB: scanSummary(2),
  added: [{ key: '10.0.0.9', hostname: 'nas', mac: null, openPorts: 2 }],
  removed: [{ key: '10.0.0.2', hostname: null, mac: null, openPorts: 0 }],
  changed: [
    {
      host: { key: '10.0.0.1', hostname: null, mac: null, openPorts: 3 },
      opened: [{ port: 443, protocol: 'tcp', service: 'https' }],
      closed: [{ port: 80, protocol: 'tcp', service: null }],
      stateChanges: [{ port: 8080, protocol: 'tcp', before: 'filtered', after: 'closed' }],
      serviceChanges: [
        { port: 22, protocol: 'tcp', before: 'ssh OpenSSH 8.9', after: 'ssh OpenSSH 9.6' },
      ],
      osBefore: 'Linux 5',
      osAfter: 'Linux 6',
      osChanged: true,
    },
  ],
  moved: [{ mac: 'AA:BB', before: '10.0.0.5', after: '10.0.0.6' }],
  unchanged: 4,
};

describe('scan diff logic', () => {
  it('lists every change with a symbol and words, not only a colour', () => {
    const entries = diffEntries(diff);
    expect(entries.map((e) => [e.symbol, e.label, e.title])).toEqual([
      ['+', 'neu', '10.0.0.9 – nas'],
      ['−', 'nicht mehr erreichbar', '10.0.0.2'],
      ['~', 'geändert', '10.0.0.1'],
      ['→', 'neue Adresse', '10.0.0.5 → 10.0.0.6'],
    ]);
    expect(entries[2].details).toEqual([
      '+ Port geöffnet: 443/tcp (https)',
      '− Port geschlossen: 80/tcp',
      '~ 8080/tcp: filtered → closed',
      '~ Dienst 22/tcp: ssh OpenSSH 8.9 → ssh OpenSSH 9.6',
      '~ Betriebssystem: Linux 5 → Linux 6',
    ]);
    expect(diffCounts(diff)).toEqual({ added: 1, removed: 1, changed: 1, moved: 1, unchanged: 4 });
  });

  it('compares the open scan with the one before it of the same targets', () => {
    const scans = [
      scanSummary(4, { targets: ['10.0.0.0/24'] }),
      scanSummary(3, { targets: ['192.168.1.0/24'], status: 'failed' }),
      scanSummary(2, { targets: ['192.168.1.0/24'] }),
      scanSummary(1, { targets: ['10.0.0.0/24'] }),
    ];
    expect(defaultPair(scans, 4)).toEqual([1, 4]);
    expect(defaultPair(scans, 2)).toEqual([1, 2]);
    expect(defaultPair(scans, null)).toEqual([1, 4]);
    expect(defaultPair([scanSummary(1)], 1)).toBeNull();
  });
});
