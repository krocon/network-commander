/** Pure logic of the monitoring charts: ranges and series. */
import { MetricKind, MetricSeries, TimeRange } from '../../core/models/zabbix.models';
import { ChartSeries, ChartSpec } from '../../shared/chart/chart-logic';
import { formatBitrate, formatDateTime, formatMs } from '../../shared/format';

export const RANGES: readonly { id: TimeRange['kind']; label: string }[] = [
  { id: 'last15m', label: 'Last 15 Minutes' },
  { id: 'last1h', label: 'Last Hour' },
  { id: 'last24h', label: 'Last 24 Hours' },
  { id: 'last7d', label: 'Last 7 Days' },
  { id: 'last30d', label: 'Last 30 Days' },
  { id: 'custom', label: 'Custom Range' },
];

export const METRICS: readonly { id: MetricKind; label: string }[] = [
  { id: 'throughput', label: 'Netzwerkdurchsatz' },
  { id: 'cpu', label: 'CPU-Auslastung' },
  { id: 'memory', label: 'RAM-Auslastung' },
  { id: 'packetErrors', label: 'Paketfehler' },
  { id: 'latency', label: 'Latenz' },
  { id: 'availability', label: 'Verfügbarkeit' },
];

/** A range from the choice; `custom` from two `datetime-local` values, or why it is wrong. */
export function rangeOf(kind: TimeRange['kind'], from: string, to: string): TimeRange | string {
  if (kind !== 'custom') return { kind } as TimeRange;
  const a = Date.parse(from);
  const b = Date.parse(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'Beginn und Ende angeben';
  if (a >= b) return 'Der Beginn muss vor dem Ende liegen';
  if (b - a > 366 * 86_400_000) return 'Höchstens ein Jahr';
  return { kind: 'custom', fromTs: Math.floor(a / 1000), toTs: Math.floor(b / 1000) };
}

function format(unit: string): (v: number) => string {
  if (unit === 'bps') return (v) => formatBitrate(v);
  if (unit === 'ms') return (v) => formatMs(v);
  if (unit === '%') return (v) => `${Math.round(v * 10) / 10} %`;
  return (v) => String(Math.round(v * 100) / 100);
}

/** One chart for all series of a metric; trends show min and max dashed. */
export function seriesChart(series: readonly MetricSeries[]): ChartSpec {
  const unit = series[0]?.unit ?? '';
  const out: ChartSeries[] = [];
  let color = 1;
  for (const s of series) {
    const name = series.length > 1 || s.label ? `${s.host} ${s.label}`.trim() : s.host;
    out.push({ name, data: s.points, color });
    if (s.source === 'trend' && s.max.length) {
      out.push({ name: `${name} max`, data: s.max, color, dashed: true });
      out.push({ name: `${name} min`, data: s.min, color, dashed: true });
    }
    color++;
  }
  return {
    kind: 'line',
    x: 'time',
    xFormat: (v) => formatDateTime(v),
    zoom: true,
    axes: [{ format: format(unit), min: unit === '%' ? 0 : undefined }],
    series: out,
  };
}
