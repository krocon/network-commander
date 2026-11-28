/** Pure logic of "Vergleich & Trends": deltas of test A and B, locations and the history. */
import {
  LocationStats,
  MetricDelta,
  PerformancePoint,
  SpeedTestComparison,
  SpeedTestFilter,
} from '../../core/models/iperf.models';
import { ChartSeries, ChartSpec } from '../../shared/chart/chart-logic';
import {
  formatBitrate,
  formatDateTime,
  formatMs,
  formatPercent,
  formatSignedPercent,
} from '../../shared/format';
import { DIRECTION_LABEL } from './speed-test-logic';

interface MetricInfo {
  readonly label: string;
  readonly format: (v: number | null) => string;
  /** Higher is better (throughput); lower is better (jitter, loss, retransmissions). */
  readonly higherIsBetter: boolean;
}

const METRICS: Readonly<Record<string, MetricInfo>> = {
  downloadBps: { label: 'Download', format: formatBitrate, higherIsBetter: true },
  uploadBps: { label: 'Upload', format: formatBitrate, higherIsBetter: true },
  avgBps: { label: 'Durchschnitt', format: formatBitrate, higherIsBetter: true },
  maxBps: { label: 'Maximum', format: formatBitrate, higherIsBetter: true },
  minBps: { label: 'Minimum', format: formatBitrate, higherIsBetter: true },
  jitterMs: { label: 'Jitter', format: formatMs, higherIsBetter: false },
  packetLossPct: { label: 'Paketverlust', format: formatPercent, higherIsBetter: false },
  retransmits: {
    label: 'Retransmissions',
    format: (v) => (v === null ? '–' : String(v)),
    higherIsBetter: false,
  },
};

export type Verdict = 'better' | 'worse' | 'same' | 'unknown';

export interface DeltaRow {
  readonly metric: string;
  readonly label: string;
  readonly a: string;
  readonly b: string;
  readonly change: string;
  readonly verdict: Verdict;
  /** Words, never colour alone. */
  readonly verdictText: string;
}

/** A change below this share counts as the same. */
const SAME = 0.5;

export function deltaRows(deltas: readonly MetricDelta[]): DeltaRow[] {
  return deltas
    .filter((d) => d.a !== null || d.b !== null)
    .map((d) => {
      const info = METRICS[d.metric] ?? {
        label: d.metric,
        format: (v: number | null) => String(v ?? '–'),
        higherIsBetter: true,
      };
      let verdict: Verdict = 'unknown';
      if (d.delta !== null) {
        const pct = d.deltaPct ?? (d.delta === 0 ? 0 : Infinity * Math.sign(d.delta));
        if (Math.abs(pct) < SAME) verdict = 'same';
        else verdict = d.delta > 0 === info.higherIsBetter ? 'better' : 'worse';
      }
      const change =
        d.delta === null
          ? '–'
          : d.deltaPct === null
            ? `${d.delta > 0 ? '+' : d.delta < 0 ? '−' : '±'}${info.format(Math.abs(d.delta))}`
            : formatSignedPercent(d.deltaPct);
      return {
        metric: d.metric,
        label: info.label,
        a: info.format(d.a),
        b: info.format(d.b),
        change,
        verdict,
        verdictText: {
          better: '▲ besser',
          worse: '▼ schlechter',
          same: '= gleich',
          unknown: 'nicht vergleichbar',
        }[verdict],
      };
    });
}

/** Interval lines of A and B over each other (B dashed). */
export function overlayChart(c: SpeedTestComparison): ChartSpec {
  const series: ChartSeries[] = [];
  let color = 1;
  for (const [tag, detail, dashed] of [
    ['A', c.a, false],
    ['B', c.b, true],
  ] as const) {
    for (const direction of ['upload', 'download'] as const) {
      const data = detail.intervals
        .filter((p) => p.direction === direction)
        .map((p) => [p.endSec, p.bps] as const);
      if (data.length === 0) continue;
      series.push({ name: `${tag} ${DIRECTION_LABEL[direction]}`, data, color: color++, dashed });
    }
  }
  return {
    kind: 'line',
    x: 'value',
    xFormat: (v) => `${Math.round(v)} s`,
    axes: [{ format: (v) => formatBitrate(v), min: 0 }],
    series,
  };
}

export const NO_LOCATION = 'Ohne Standort';

export interface LocationRow {
  readonly location: string;
  readonly runs: number;
  readonly download: string;
  readonly downloadRange: string;
  readonly upload: string;
  readonly uploadRange: string;
  readonly jitter: string;
  readonly loss: string;
}

export function locationRows(stats: readonly LocationStats[]): LocationRow[] {
  return stats.map((s) => ({
    location: s.location ?? NO_LOCATION,
    runs: s.runs,
    download: formatBitrate(s.downloadBps.median),
    downloadRange: s.downloadBps.count
      ? `${formatBitrate(s.downloadBps.min)} – ${formatBitrate(s.downloadBps.max)}`
      : '–',
    upload: formatBitrate(s.uploadBps.median),
    uploadRange: s.uploadBps.count
      ? `${formatBitrate(s.uploadBps.min)} – ${formatBitrate(s.uploadBps.max)}`
      : '–',
    jitter: formatMs(s.jitterMs.median),
    loss: formatPercent(s.packetLossPct.median),
  }));
}

/** Grouped bars: median download and upload per location. */
export function locationChart(stats: readonly LocationStats[]): ChartSpec {
  return {
    kind: 'bar',
    x: 'category',
    categories: stats.map((s) => s.location ?? NO_LOCATION),
    axes: [{ format: (v) => formatBitrate(v), min: 0 }],
    series: [
      { name: 'Download (Median)', data: stats.map((s) => s.downloadBps.median), color: 1 },
      { name: 'Upload (Median)', data: stats.map((s) => s.uploadBps.median), color: 2 },
    ],
  };
}

/** Throughput over time, with zoom. */
export function trendChart(points: readonly PerformancePoint[]): ChartSpec {
  const pick = (key: 'downloadBps' | 'uploadBps') =>
    points.filter((p) => p[key] !== null).map((p) => [p.at, p[key]] as const);
  const series: ChartSeries[] = [
    { name: 'Download', data: pick('downloadBps'), color: 1 },
    { name: 'Upload', data: pick('uploadBps'), color: 2 },
  ].filter((s) => s.data.length > 0);
  const jitter = points.filter((p) => p.jitterMs !== null).map((p) => [p.at, p.jitterMs] as const);
  if (jitter.length > 0)
    series.push({ name: 'Jitter', data: jitter, axis: 1, color: 4, dashed: true });
  return {
    kind: 'line',
    x: 'time',
    xFormat: (v) => formatDateTime(v),
    zoom: true,
    axes: [
      { format: (v) => formatBitrate(v), min: 0 },
      { name: 'ms', format: (v) => formatMs(v), min: 0 },
    ],
    series,
  };
}

/** Days back of a period choice; `null` = all. */
export const PERIODS: readonly { id: string; label: string; days: number | null }[] = [
  { id: '1', label: '24 Stunden', days: 1 },
  { id: '7', label: '7 Tage', days: 7 },
  { id: '30', label: '30 Tage', days: 30 },
  { id: '365', label: '1 Jahr', days: 365 },
  { id: 'all', label: 'alles', days: null },
];

export function filterFor(
  period: string,
  location: string,
  protocol: string,
  now: number,
): SpeedTestFilter {
  const days = PERIODS.find((p) => p.id === period)?.days ?? null;
  return {
    location: location === '' ? null : location === NO_LOCATION ? '' : location,
    server: null,
    protocol: protocol === 'tcp' || protocol === 'udp' ? protocol : null,
    fromMs: days === null ? null : now - days * 86_400_000,
    toMs: null,
  };
}
