import {
  HistoryItem,
  HistoryKind,
  NetworkEvolution,
  ReportFormat,
  ReportSpec,
} from '../../core/models/reports.models';
import { ChartSpec } from '../../shared/chart/chart-logic';
import { formatDateTime } from '../../shared/format';

export const HISTORY_KINDS: readonly (readonly [HistoryKind, string])[] = [
  ['scan', 'Scans'],
  ['capture', 'Mitschnitte'],
  ['speedTest', 'Speed Tests'],
  ['monitoringSnapshot', 'Monitoring-Snapshots'],
  ['alert', 'Alerts'],
  ['networkChange', 'Netzwerkänderungen'],
];

export const KIND_LABEL: Record<HistoryKind, string> = Object.fromEntries(
  HISTORY_KINDS.map(([k, l]) => [k, l]),
) as Record<HistoryKind, string>;

export const FORMATS: readonly (readonly [ReportFormat, string])[] = [
  ['pdf', 'PDF-Bericht'],
  ['csv', 'CSV'],
  ['json', 'JSON'],
  ['xml', 'XML'],
  ['pcapng', 'PCAPNG (ein Mitschnitt)'],
];

export type Period = '7d' | '30d' | '90d' | '365d' | 'all';

export const PERIODS: readonly (readonly [Period, string])[] = [
  ['7d', 'Letzte 7 Tage'],
  ['30d', 'Letzte 30 Tage'],
  ['90d', 'Letzte 90 Tage'],
  ['365d', 'Letztes Jahr'],
  ['all', 'Gesamter Zeitraum'],
];

const DAY = 86_400_000;

/** `[from, to]` of a period at `now`; `all` has no bounds. */
export function periodRange(p: Period, now: number): [number | null, number | null] {
  const days = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 } as const;
  return p === 'all' ? [null, null] : [now - days[p] * DAY, now];
}

/** Rows of the history table. */
export interface HistoryRow {
  readonly key: string;
  readonly kind: string;
  readonly title: string;
  readonly detail: string;
  readonly time: number;
  /** `time` as text for the table. */
  readonly when: string;
  readonly item: HistoryItem;
}

export function historyRows(items: readonly HistoryItem[]): HistoryRow[] {
  return items.map((i) => ({
    key: `${i.kind}:${i.id}`,
    kind: KIND_LABEL[i.kind] ?? i.kind,
    title: i.title,
    detail: i.fileMissing ? `⚠ ${i.detail}` : i.detail,
    time: i.timestamp,
    when: formatDateTime(i.timestamp),
    item: i,
  }));
}

/** Where a history entry is opened. */
export function openLink(
  item: HistoryItem,
): { path: string; query: Record<string, string | number> } | null {
  switch (item.kind) {
    case 'scan':
    case 'networkChange':
      return item.refId === null ? null : { path: '/network-scanner', query: { scan: item.refId } };
    case 'capture':
      return item.fileMissing ? null : { path: '/packet-analyzer', query: { capture: item.id } };
    case 'speedTest':
      return { path: '/speed-test', query: { test: item.id } };
    case 'monitoringSnapshot':
      return item.refId === null ? null : { path: '/monitoring', query: { server: item.refId } };
    case 'alert':
      return { path: '/monitoring', query: { tab: 'alerts' } };
    default:
      return null;
  }
}

/** Why a report cannot be made yet, or `null`. */
export function reportProblem(spec: ReportSpec): string | null {
  if (!spec.title.trim()) return 'Bitte einen Titel angeben.';
  if (spec.title.trim().length > 200) return 'Der Titel ist zu lang (höchstens 200 Zeichen).';
  if (spec.fromMs !== null && spec.toMs !== null && spec.fromMs > spec.toMs) {
    return 'Der Zeitraum beginnt nach seinem Ende.';
  }
  if (spec.format === 'pcapng' && spec.captureIds.length !== 1) {
    return 'Für PCAPNG genau einen Mitschnitt auswählen.';
  }
  if (spec.compareScans && spec.compareScans[0] === spec.compareScans[1]) {
    return 'Für den Scan-Vergleich zwei verschiedene Scans wählen.';
  }
  if (spec.compareTests && spec.compareTests[0] === spec.compareTests[1]) {
    return 'Für den Test-Vergleich zwei verschiedene Tests wählen.';
  }
  return null;
}

/** Devices and open ports per scan over time. */
export function evolutionSpec(e: NetworkEvolution): ChartSpec {
  return {
    kind: 'line',
    x: 'time',
    series: [
      { name: 'Geräte online', data: e.points.map((p) => [p.t, p.devices] as const), color: 1 },
      {
        name: 'Offene Ports',
        data: e.points.map((p) => [p.t, p.openPorts] as const),
        color: 2,
        axis: 1,
      },
    ],
    axes: [
      { name: 'Geräte', min: 0, format: (v) => String(Math.round(v)) },
      { name: 'Ports', min: 0, format: (v) => String(Math.round(v)) },
    ],
    zoom: true,
  };
}

export const CHANGE_LABEL: Record<string, string> = {
  device_added: 'Neues Gerät',
  device_removed: 'Gerät verschwunden',
  port_opened: 'Port geöffnet',
  port_closed: 'Port geschlossen',
  service_changed: 'Dienst geändert',
};

export function formatSize(bytes: number | null): string {
  if (bytes === null) return '–';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MiB`;
}
