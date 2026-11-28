import { describe, expect, it } from 'vitest';
import { speedTest } from '../../../testing/fake-backend-api';
import { LocationStats } from '../../core/models/iperf.models';
import {
  NO_LOCATION,
  deltaRows,
  filterFor,
  locationChart,
  locationRows,
  overlayChart,
  trendChart,
} from './speed-test-compare-logic';

describe('speed test comparison', () => {
  it('turns deltas into rows with a verdict in words', () => {
    const rows = deltaRows([
      { metric: 'downloadBps', a: 100e6, b: 150e6, delta: 50e6, deltaPct: 50 },
      { metric: 'jitterMs', a: 1, b: 2, delta: 1, deltaPct: 100 },
      { metric: 'retransmits', a: 0, b: 4, delta: 4, deltaPct: null },
      { metric: 'uploadBps', a: 100e6, b: 100.1e6, delta: 0.1e6, deltaPct: 0.1 },
      { metric: 'packetLossPct', a: null, b: null, delta: null, deltaPct: null },
      { metric: 'maxBps', a: null, b: 5, delta: null, deltaPct: null },
    ]);
    expect(rows.map((r) => [r.label, r.change, r.verdictText])).toEqual([
      ['Download', '+50,0 %', '▲ besser'],
      ['Jitter', '+100,0 %', '▼ schlechter'],
      ['Retransmissions', '+4', '▼ schlechter'],
      ['Upload', '+0,10 %', '= gleich'],
      ['Maximum', '–', 'nicht vergleichbar'],
    ]);
    expect(rows[0].a).toBe('100 Mbit/s');
  });

  it('lays A and B over each other', () => {
    const point = (endSec: number, bps: number, direction: 'upload' | 'download') => ({
      seq: 0,
      startSec: endSec - 1,
      endSec,
      direction,
      bps,
      bytes: 0,
      retransmits: null,
      jitterMs: null,
      lostPackets: null,
      totalPackets: null,
    });
    const spec = overlayChart({
      a: { summary: speedTest(1), intervals: [point(1, 5, 'upload')] },
      b: { summary: speedTest(2), intervals: [point(1, 6, 'upload'), point(1, 2, 'download')] },
      deltas: [],
    });
    expect(spec.series.map((s) => [s.name, s.dashed])).toEqual([
      ['A Upload', false],
      ['B Upload', true],
      ['B Download', true],
    ]);
  });

  it('names locations and charts their medians', () => {
    const stats: LocationStats[] = [
      {
        location: null,
        runs: 2,
        downloadBps: { count: 2, mean: 2, median: 2e6, min: 1e6, max: 3e6 },
        uploadBps: { count: 0, mean: null, median: null, min: null, max: null },
        jitterMs: { count: 0, mean: null, median: null, min: null, max: null },
        packetLossPct: { count: 0, mean: null, median: null, min: null, max: null },
      },
    ];
    expect(locationRows(stats)[0]).toMatchObject({
      location: NO_LOCATION,
      download: '2,00 Mbit/s',
      downloadRange: '1,00 Mbit/s – 3,00 Mbit/s',
      upload: '–',
      uploadRange: '–',
    });
    expect(locationChart(stats).categories).toEqual([NO_LOCATION]);
  });

  it('builds the trend and the filter', () => {
    const spec = trendChart([
      {
        testId: 1,
        at: 10,
        location: null,
        server: 's',
        protocol: 'udp',
        downloadBps: null,
        uploadBps: 5,
        jitterMs: 0.2,
        packetLossPct: 0,
      },
    ]);
    expect(spec.series.map((s) => s.name)).toEqual(['Upload', 'Jitter']);
    expect(spec.zoom).toBe(true);
    expect(filterFor('7', NO_LOCATION, 'udp', 8 * 86_400_000)).toEqual({
      location: '',
      server: null,
      protocol: 'udp',
      fromMs: 86_400_000,
      toMs: null,
    });
    expect(filterFor('all', '', '', 0)).toMatchObject({
      location: null,
      protocol: null,
      fromMs: null,
    });
  });
});
