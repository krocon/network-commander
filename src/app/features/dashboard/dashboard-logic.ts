import {
  DashboardKpis,
  HealthScore,
  NamedSeries,
  NamedValue,
  TrafficBar,
} from '../../core/models/project.models';
import { ChartSpec } from '../../shared/chart/chart-logic';
import { formatBitrate, formatDateTime, formatMs } from '../../shared/format';

export interface KpiView {
  readonly value: string;
  /** Where the figure comes from (tooltip), or why there is none. */
  readonly source: string;
  /** Module that has the data; shown as link when there is no value. */
  readonly route: string;
  readonly empty: boolean;
}

const source = (k: DashboardKpis, key: string) => k.sources.find(([s]) => s === key)?.[1] ?? '';

/** The text of a KPI card; `–` and a hint where the source is missing. */
export function kpiView(id: string, k: DashboardKpis | null): KpiView {
  const n = (v: number | null | undefined) => (v == null ? '–' : String(v));
  const view = (value: string, src: string, route: string, missing: string): KpiView => ({
    value,
    empty: value === '–',
    source: value === '–' ? missing : src,
    route,
  });
  const scan = 'Noch kein Nmap-Scan und kein Zabbix-Server in diesem Projekt';
  switch (id) {
    case 'kpi-devices':
      return view(n(k?.totalDevices), k ? source(k, 'devices') : '', '/network-scanner', scan);
    case 'kpi-online':
      return view(n(k?.onlineDevices), k ? source(k, 'devices') : '', '/network-scanner', scan);
    case 'kpi-offline':
      return view(
        n(k?.offlineDevices),
        k
          ? `${source(k, 'devices')}; offline = im vorigen Scan da, jetzt nicht, oder in Zabbix nicht erreichbar`
          : '',
        '/network-scanner',
        scan,
      );
    case 'kpi-ports':
      return view(
        n(k?.openPorts),
        k ? source(k, 'openPorts') : '',
        '/network-scanner',
        'Noch kein Nmap-Scan',
      );
    case 'kpi-alerts':
      return view(
        n(k?.activeAlerts),
        k ? `Offene Probleme: ${source(k, 'alerts')}` : '',
        '/monitoring',
        'Kein verbundener Zabbix-Server',
      );
    case 'kpi-bandwidth':
      return view(
        k?.currentBandwidthBps == null ? '–' : formatBitrate(k.currentBandwidthBps),
        k ? `Letzte Messung: ${source(k, 'bandwidth')}` : '',
        '/speed-test',
        'Noch kein Speed Test',
      );
    case 'kpi-latency':
      return view(
        k?.averageLatencyMs == null ? '–' : formatMs(k.averageLatencyMs),
        k ? source(k, 'latency') : '',
        '/monitoring',
        'Kein Zabbix-Host mit ICMP-Ping',
      );
    case 'kpi-last-scan':
      return view(
        k?.lastScanAt == null ? '–' : formatDateTime(k.lastScanAt),
        k ? source(k, 'openPorts') : '',
        '/network-scanner',
        'Noch kein Nmap-Scan',
      );
    default:
      return view('–', '', '/', '');
  }
}

const count = (v: number) => String(Math.round(v));

function timeSeries(series: readonly NamedSeries[], names?: Record<string, 0 | 1>) {
  return series.map((s, i) => ({
    name: s.name,
    data: s.points.map((p) => [p.t, p.v] as const),
    axis: names?.[s.name] ?? 0,
    color: i + 1,
  }));
}

export function trafficSpec(bars: readonly TrafficBar[]): ChartSpec {
  return {
    kind: 'bar',
    x: 'category',
    categories: bars.map((b) => b.name),
    series: [
      { name: 'Eingang', data: bars.map((b) => b.inBps), color: 1 },
      { name: 'Ausgang', data: bars.map((b) => b.outBps), color: 2 },
    ],
    axes: [{ format: formatBitrate }],
  };
}

export function bandwidthSpec(series: readonly NamedSeries[]): ChartSpec {
  return {
    kind: 'line',
    x: 'time',
    series: timeSeries(series),
    axes: [{ format: formatBitrate }],
    zoom: true,
  };
}

export function availabilitySpec(series: readonly NamedSeries[]): ChartSpec {
  return {
    kind: 'area',
    x: 'time',
    series: timeSeries(series),
    axes: [{ name: 'Geräte', format: count, min: 0 }],
  };
}

export function distributionSpec(values: readonly NamedValue[], name: string): ChartSpec {
  return {
    kind: 'pie',
    x: 'category',
    categories: values.map((v) => v.name),
    series: [{ name, data: values.map((v) => v.value) }],
  };
}

export function portsSpec(values: readonly NamedValue[]): ChartSpec {
  return {
    kind: 'bar',
    x: 'category',
    categories: values.map((v) => v.name),
    series: [{ name: 'Hosts mit offenem Port', data: values.map((v) => v.value), color: 3 }],
    axes: [{ format: count, min: 0 }],
  };
}

export function healthSpec(h: HealthScore): ChartSpec {
  return {
    kind: 'bar',
    x: 'category',
    categories: h.parts.map((p) => p.label),
    series: [{ name: 'Teilwert', data: h.parts.map((p) => Math.round(p.value)), color: 4 }],
    axes: [{ format: (v) => `${Math.round(v)}`, min: 0, max: 100 }],
  };
}

/** How the score is made, for the tooltip. */
export function healthText(h: HealthScore): string {
  if (h.score === null)
    return 'Keine Daten: es braucht einen Scan, Zabbix oder einen UDP-Speed-Test.';
  return [
    `Mittelwert der Teilwerte (0–100): ${h.score}`,
    ...h.parts.map((p) => `${p.label} ${Math.round(p.value)} – ${p.detail}`),
    'Verfügbarkeit = erreichbar / bekannt; Alarme = 100 − 20 je hohem, − 5 je weiterem Problem; Verlust = 100 − 10 × %',
  ].join('\n');
}

export function performanceSpec(series: readonly NamedSeries[]): ChartSpec {
  return {
    kind: 'line',
    x: 'time',
    series: timeSeries(series, { 'Jitter (ms)': 1, Retransmits: 1 }),
    axes: [{ name: 'Durchsatz', format: formatBitrate }, { name: 'Jitter ms / Retransmits' }],
    zoom: true,
  };
}

/** Activity feed: the eight kinds of prompt 011, with a German label. */
export const FEED_KINDS: readonly (readonly [string, string])[] = [
  ['device_discovered', 'Neues Gerät'],
  ['device_offline', 'Gerät offline'],
  ['port_opened', 'Port geöffnet'],
  ['port_closed', 'Port geschlossen'],
  ['monitoring_alert', 'Monitoring Alert'],
  ['speed_test_finished', 'Speed Test abgeschlossen'],
  ['capture_started', 'Packet Capture gestartet'],
  ['scan_finished', 'Scan abgeschlossen'],
];

export { analysisLink } from '../../core/navigation/links';
