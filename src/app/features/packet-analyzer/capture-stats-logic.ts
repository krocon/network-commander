/** Pure logic of the capture statistics: rows, charts and the filters they lead to. */
import {
  ConversationRow,
  EndpointRow,
  ExpertEntry,
  HierarchyNode,
  IoPoint,
  LengthBucket,
  StatsLayer,
} from '../../core/models/capture.models';
import { ChartSpec } from '../../shared/chart/chart-logic';
import { formatBytes } from '../../shared/format';
import { StatusKind } from '../../shared/status-badge';

/** `frame.time_relative` between two seconds, as a display filter. */
export function timeRangeFilter(from: number, to: number): string {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.max(from, to);
  return `frame.time_relative >= ${a.toFixed(6)} && frame.time_relative <= ${b.toFixed(6)}`;
}

export interface HierarchyRow {
  readonly key: string;
  readonly protocol: string;
  readonly depth: number;
  readonly frames: number;
  readonly bytes: string;
  readonly percent: number;
  /** Bar width 0–100. */
  readonly bar: number;
}

export function hierarchyRows(nodes: readonly HierarchyNode[]): HierarchyRow[] {
  const out: HierarchyRow[] = [];
  const walk = (list: readonly HierarchyNode[], depth: number, prefix: string) => {
    list.forEach((n, i) => {
      const key = `${prefix}${i}`;
      out.push({
        key,
        protocol: n.protocol,
        depth,
        frames: n.frames,
        bytes: formatBytes(n.bytes),
        percent: Math.round(n.percent * 10) / 10,
        bar: Math.max(0, Math.min(100, n.percent)),
      });
      walk(n.children, depth + 1, `${key}.`);
    });
  };
  walk(nodes, 0, '');
  return out;
}

const LAYER_FIELD: Readonly<Record<StatsLayer, string>> = {
  ethernet: 'eth.addr',
  ipv4: 'ip.addr',
  ipv6: 'ipv6.addr',
  tcp: 'ip.addr',
  udp: 'ip.addr',
};

function addressFilter(layer: StatsLayer, address: string): string {
  const field = address.includes(':') && layer !== 'ethernet' ? 'ipv6.addr' : LAYER_FIELD[layer];
  return `${field} == ${address}`;
}

export function endpointFilter(layer: StatsLayer, row: EndpointRow): string {
  const addr = addressFilter(layer, row.address);
  if ((layer === 'tcp' || layer === 'udp') && row.port !== null)
    return `${addr} && ${layer}.port == ${row.port}`;
  return addr;
}

/** `a:port` of the conversation tap into address and port. */
function split(endpoint: string, layer: StatsLayer): { address: string; port: number | null } {
  if (layer !== 'tcp' && layer !== 'udp') return { address: endpoint, port: null };
  const at = endpoint.lastIndexOf(':');
  const port = Number(endpoint.slice(at + 1));
  return at > 0 && Number.isInteger(port)
    ? { address: endpoint.slice(0, at).replace(/^\[|\]$/g, ''), port }
    : { address: endpoint, port: null };
}

export function conversationFilter(layer: StatsLayer, row: ConversationRow): string {
  const a = split(row.a, layer);
  const b = split(row.b, layer);
  const parts = [addressFilter(layer, a.address), addressFilter(layer, b.address)];
  if (a.port !== null && b.port !== null) {
    parts.push(`${layer}.port == ${a.port}`, `${layer}.port == ${b.port}`);
  }
  return parts.join(' && ');
}

export function ioChart(points: readonly IoPoint[]): ChartSpec {
  return {
    kind: 'bar',
    x: 'value',
    xFormat: (v) => `${Math.round(v * 100) / 100} s`,
    zoom: true,
    axes: [
      { name: 'Pakete', min: 0 },
      { name: 'Bytes', format: (v) => formatBytes(v), min: 0 },
    ],
    series: [
      { name: 'Pakete', data: points.map((p) => [p.start, p.frames] as const), color: 1 },
      {
        name: 'Bytes',
        data: points.map((p) => [p.start, p.bytes] as const),
        axis: 1,
        kind: 'line',
        color: 2,
      },
    ],
  };
}

export function lengthChart(buckets: readonly LengthBucket[]): ChartSpec {
  return {
    kind: 'bar',
    x: 'category',
    categories: buckets.map((b) => b.label),
    axes: [{ name: 'Pakete', min: 0 }],
    series: [{ name: 'Pakete', data: buckets.map((b) => b.count), color: 1 }],
  };
}

export function severityKind(severity: string): StatusKind {
  if (severity === 'error') return 'offline';
  if (severity === 'warning') return 'warning';
  if (severity === 'note') return 'busy';
  return 'unknown';
}

export const SEVERITY_LABEL: Readonly<Record<string, string>> = {
  error: 'Fehler',
  warning: 'Warnung',
  note: 'Hinweis',
  chat: 'Info',
  comment: 'Kommentar',
};

export function expertCounts(entries: readonly ExpertEntry[]): Record<string, number> {
  const out: Record<string, number> = { error: 0, warning: 0, note: 0, chat: 0, comment: 0 };
  for (const e of entries) out[e.severity] = (out[e.severity] ?? 0) + e.count;
  return out;
}
