import { describe, expect, it } from 'vitest';
import { ChartSpec, buildOption, describeChart, readTheme } from './chart-logic';

const style = (vars: Record<string, string>) => ({
  getPropertyValue: (name: string) => vars[name] ?? '',
});

describe('chart logic', () => {
  const theme = readTheme(
    style({ '--chart-1': '#111111', '--chart-2': '#222222', '--text': '#eeeeee' }),
  );

  it('reads the colours of the scheme and falls back', () => {
    expect(theme.series.slice(0, 3)).toEqual(['#111111', '#222222', '#4cc38a']);
    expect(theme.text).toBe('#eeeeee');
  });

  it('builds a time line chart with two axes and zoom', () => {
    const spec: ChartSpec = {
      kind: 'line',
      x: 'time',
      zoom: true,
      live: true,
      axes: [{ name: 'Mbit/s' }, { name: 'ms' }],
      series: [
        {
          name: 'Download',
          data: [
            [1, 10],
            [2, 12],
          ],
        },
        { name: 'Jitter', data: [[1, 0.4]], axis: 1, color: 2, dashed: true },
      ],
    };
    const o = JSON.parse(JSON.stringify(buildOption(spec, theme)));
    expect(o['animation']).toBe(false);
    expect(o['xAxis'].type).toBe('time');
    expect(o['yAxis']).toHaveLength(2);
    expect(o['series'][1]).toMatchObject({
      yAxisIndex: 1,
      color: '#222222',
      lineStyle: { type: 'dashed' },
    });
    expect(o['dataZoom']).toHaveLength(2);
    expect(o['legend'].show).toBe(true);
  });

  it('builds a pie with one colour per slice', () => {
    const o = JSON.parse(
      JSON.stringify(
        buildOption(
          {
            kind: 'pie',
            x: 'category',
            categories: ['TCP', 'UDP'],
            series: [{ name: 'Protokolle', data: [3, 1] }],
          },
          theme,
        ),
      ),
    );
    expect(o['series'][0].data).toEqual([
      { name: 'TCP', value: 3, itemStyle: { color: '#111111' } },
      { name: 'UDP', value: 1, itemStyle: { color: '#222222' } },
    ]);
  });

  it('describes the data in words', () => {
    const spec: ChartSpec = {
      kind: 'line',
      x: 'value',
      axes: [{ format: (v) => `${v} Mbit/s` }],
      series: [
        {
          name: 'Upload',
          data: [
            [0, 5],
            [1, 9],
            [2, 7],
          ],
        },
        { name: 'Leer', data: [] },
      ],
    };
    expect(describeChart(spec, 'Bandbreite')).toBe(
      'Bandbreite. Upload: 3 Werte, zuletzt 7 Mbit/s, höchstens 9 Mbit/s; Leer: keine Werte',
    );
  });
});
