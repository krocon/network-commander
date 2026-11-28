import { HistoryItem, ReportSpec } from '../../core/models/reports.models';
import {
  HISTORY_KINDS,
  evolutionSpec,
  formatSize,
  historyRows,
  openLink,
  periodRange,
  reportProblem,
} from './reports-logic';

const item = (change: Partial<HistoryItem>): HistoryItem => ({
  kind: 'scan',
  id: 1,
  title: 'LAN',
  detail: '',
  timestamp: 5,
  fileMissing: false,
  refId: 1,
  refSub: null,
  ...change,
});

const spec = (change: Partial<ReportSpec> = {}): ReportSpec => ({
  title: 'Bericht',
  projectId: 1,
  fromMs: null,
  toMs: null,
  kinds: [],
  scanIds: [],
  testIds: [],
  captureIds: [],
  compareScans: null,
  compareTests: null,
  format: 'pdf',
  ...change,
});

describe('reports-logic', () => {
  it('names all six kinds of the history', () => {
    expect(HISTORY_KINDS.map(([k]) => k)).toEqual([
      'scan',
      'capture',
      'speedTest',
      'monitoringSnapshot',
      'alert',
      'networkChange',
    ]);
  });

  it('computes periods', () => {
    expect(periodRange('all', 100)).toEqual([null, null]);
    expect(periodRange('7d', 10 * 86_400_000)).toEqual([3 * 86_400_000, 10 * 86_400_000]);
  });

  it('maps history rows and links, and says when a capture file is gone', () => {
    const rows = historyRows([
      item({ kind: 'capture', id: 4, detail: 'Datei nicht mehr vorhanden', fileMissing: true }),
    ]);
    expect(rows[0]).toMatchObject({
      key: 'capture:4',
      kind: 'Mitschnitte',
      detail: '⚠ Datei nicht mehr vorhanden',
    });
    expect(openLink(rows[0].item)).toBeNull();
    expect(openLink(item({}))).toEqual({ path: '/network-scanner', query: { scan: 1 } });
    expect(openLink(item({ kind: 'networkChange', refId: 9 }))?.query).toEqual({ scan: 9 });
    expect(openLink(item({ kind: 'speedTest', id: 3 }))?.query).toEqual({ test: 3 });
    expect(openLink(item({ kind: 'monitoringSnapshot', refId: 2 }))?.query).toEqual({ server: 2 });
    expect(openLink(item({ kind: 'alert' }))?.query).toEqual({ tab: 'alerts' });
  });

  it('validates a report before it is made', () => {
    expect(reportProblem(spec())).toBeNull();
    expect(reportProblem(spec({ title: ' ' }))).toContain('Titel');
    expect(reportProblem(spec({ fromMs: 5, toMs: 1 }))).toContain('Zeitraum');
    expect(reportProblem(spec({ format: 'pcapng' }))).toContain('genau einen');
    expect(reportProblem(spec({ format: 'pcapng', captureIds: [3] }))).toBeNull();
    expect(reportProblem(spec({ compareScans: [2, 2] }))).toContain('zwei verschiedene');
    expect(reportProblem(spec({ compareTests: [1, 1] }))).toContain('Test-Vergleich');
  });

  it('draws devices and ports on two axes and formats sizes', () => {
    const s = evolutionSpec({
      points: [{ t: 1, scanId: 1, devices: 3, openPorts: 7 }],
      changes: [],
      devicesAdded: 0,
      devicesRemoved: 0,
      portsOpened: 0,
      portsClosed: 0,
      servicesChanged: 0,
    });
    expect(s.series.map((x) => x.axis ?? 0)).toEqual([0, 1]);
    expect(s.series[1].data).toEqual([[1, 7]]);
    expect(formatSize(null)).toBe('–');
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(2048)).toBe('2,0 KiB');
    expect(formatSize(3 * 1024 * 1024)).toBe('3,0 MiB');
  });
});
