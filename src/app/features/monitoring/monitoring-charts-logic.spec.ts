import { describe, expect, it } from 'vitest';
import { rangeOf, seriesChart } from './monitoring-charts-logic';

describe('monitoring charts logic', () => {
  it('builds ranges and checks a custom one', () => {
    expect(rangeOf('last7d', '', '')).toEqual({ kind: 'last7d' });
    expect(rangeOf('custom', '2026-11-01T10:00', '2026-11-01T09:00')).toBe(
      'Der Beginn muss vor dem Ende liegen',
    );
    expect(rangeOf('custom', '', '2026-11-01T09:00')).toBe('Beginn und Ende angeben');
    const r = rangeOf('custom', '2026-11-01T00:00Z', '2026-11-02T00:00Z');
    expect(r).toEqual({ kind: 'custom', fromTs: 1_793_491_200, toTs: 1_793_577_600 });
  });

  it('adds min and max of trends', () => {
    const spec = seriesChart([
      {
        hostId: '1',
        host: 'srv',
        label: 'CPU',
        unit: '%',
        source: 'trend',
        points: [[1, 2]],
        min: [[1, 1]],
        max: [[1, 3]],
        downsampled: false,
      },
    ]);
    expect(spec.series.map((s) => [s.name, s.dashed ?? false])).toEqual([
      ['srv CPU', false],
      ['srv CPU max', true],
      ['srv CPU min', true],
    ]);
    expect(spec.x).toBe('time');
  });
});
