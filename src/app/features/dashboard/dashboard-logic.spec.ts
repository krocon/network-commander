import { dashboardSnapshot } from '../../../testing/fake-backend-api';
import {
  FEED_KINDS,
  analysisLink,
  availabilitySpec,
  distributionSpec,
  healthSpec,
  healthText,
  kpiView,
  performanceSpec,
  trafficSpec,
} from './dashboard-logic';

describe('dashboard-logic', () => {
  it('shows – and the missing source for KPIs without data', () => {
    const k = dashboardSnapshot(1).kpis;
    for (const id of [
      'kpi-devices',
      'kpi-online',
      'kpi-offline',
      'kpi-ports',
      'kpi-alerts',
      'kpi-bandwidth',
      'kpi-latency',
      'kpi-last-scan',
    ]) {
      const v = kpiView(id, k);
      expect(v.value).toBe('–');
      expect(v.empty).toBe(true);
      expect(v.source.length).toBeGreaterThan(5);
    }
    expect(kpiView('kpi-alerts', null).route).toBe('/monitoring');
  });

  it('formats KPIs with their source', () => {
    const k = {
      ...dashboardSnapshot(1).kpis,
      totalDevices: 12,
      currentBandwidthBps: 9.4e8,
      averageLatencyMs: 2.5,
      sources: [
        ['devices', 'Scan #3 „LAN“'],
        ['bandwidth', 'Speed Test #7 (nas)'],
      ] as [string, string][],
    };
    expect(kpiView('kpi-devices', k)).toMatchObject({ value: '12', source: 'Scan #3 „LAN“' });
    expect(kpiView('kpi-bandwidth', k).value).toContain('940');
    expect(kpiView('kpi-bandwidth', k).source).toContain('Speed Test #7');
    expect(kpiView('kpi-latency', k).value).toBe('2,5 ms');
  });

  it('builds the chart specs from the snapshot parts', () => {
    const t = trafficSpec([{ name: 'core eth0', inBps: 10, outBps: 5 }]);
    expect(t.categories).toEqual(['core eth0']);
    expect(t.series.map((s) => s.data)).toEqual([[10], [5]]);
    const a = availabilitySpec([{ name: 'Online', points: [{ t: 1, v: 4 }] }]);
    expect(a.series[0].data).toEqual([[1, 4]]);
    const p = performanceSpec([
      { name: 'Durchsatz', points: [{ t: 1, v: 1e6 }] },
      { name: 'Jitter (ms)', points: [{ t: 1, v: 3 }] },
    ]);
    expect(p.series.map((s) => s.axis)).toEqual([0, 1]);
    expect(distributionSpec([{ name: 'TCP', value: 9 }], 'Pakete').kind).toBe('pie');
    const h = {
      score: 80,
      parts: [{ key: 'loss', label: 'Paketverlust', value: 80, detail: '2 %' }],
    };
    expect(healthSpec(h).series[0].data).toEqual([80]);
    expect(healthText(h)).toContain('Paketverlust 80 – 2 %');
    expect(healthText({ score: null, parts: [] })).toContain('Keine Daten');
  });

  it('knows the eight feed kinds and the links of analyses', () => {
    expect(FEED_KINDS.length).toBe(8);
    expect(analysisLink('scan', 3)).toEqual({ path: '/network-scanner', query: { scan: 3 } });
    expect(analysisLink('device', 3, '9')).toEqual({
      path: '/network-scanner',
      query: { scan: 3, host: '9' },
    });
    expect(analysisLink('capture', 4).path).toBe('/packet-analyzer');
    expect(analysisLink('speedTest', 5).query).toEqual({ test: 5 });
    expect(analysisLink('zabbixHost', 1, '10084').query).toEqual({ server: 1, host: '10084' });
    expect(analysisLink('?', 1).path).toBe('/');
  });
});
