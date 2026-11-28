/**
 * Pure logic of the Speed Test: the form and its checks (the backend checks again), the live
 * figures from interval points, the chart description and the history rows.
 */
import {
  Direction,
  IntervalPoint,
  IpVersion,
  Protocol,
  SpeedTestConfig,
  SpeedTestMode,
  SpeedTestStatus,
  SpeedTestSummary,
} from '../../core/models/iperf.models';
import { ChartSeries, ChartSpec } from '../../shared/chart/chart-logic';
import {
  formatBitrate,
  formatBytes,
  formatDateTime,
  formatMs,
  formatPercent,
} from '../../shared/format';
import { StatusKind } from '../../shared/status-badge';
import { parseTarget } from '../network-scanner/scanner-logic';

export interface ModeInfo {
  readonly id: SpeedTestMode;
  readonly label: string;
  readonly description: string;
}

export const MODES: readonly ModeInfo[] = [
  { id: 'tcpClient', label: 'TCP Client', description: 'Dieser Rechner sendet per TCP (Upload).' },
  { id: 'udpClient', label: 'UDP Client', description: 'Dieser Rechner sendet per UDP (Upload).' },
  {
    id: 'reverse',
    label: 'Reverse',
    description: 'Der Server sendet, dieser Rechner empfängt (Download).',
  },
  {
    id: 'bidirectional',
    label: 'Bidirektional',
    description: 'Beide senden gleichzeitig; Upload und Download getrennt.',
  },
];

export function modeLabel(mode: SpeedTestMode): string {
  return MODES.find((m) => m.id === mode)?.label ?? mode;
}

export function effectiveProtocol(config: Pick<SpeedTestConfig, 'mode' | 'protocol'>): Protocol {
  if (config.mode === 'tcpClient') return 'tcp';
  if (config.mode === 'udpClient') return 'udp';
  return config.protocol;
}

export function directionsOf(mode: SpeedTestMode): Direction[] {
  if (mode === 'reverse') return ['download'];
  if (mode === 'bidirectional') return ['upload', 'download'];
  return ['upload'];
}

/** The form as typed. */
export interface SpeedForm {
  readonly mode: SpeedTestMode;
  readonly serverAddress: string;
  readonly port: string;
  readonly protocol: Protocol;
  readonly ipVersion: IpVersion;
  readonly durationSecs: string;
  readonly intervalSecs: string;
  readonly parallelStreams: string;
  readonly targetBandwidthMbps: string;
  readonly tcpMss: string;
  readonly windowSizeKb: string;
  readonly dscp: string;
  readonly label: string;
  readonly location: string;
}

export const DEFAULT_SPEED_FORM: SpeedForm = {
  mode: 'tcpClient',
  serverAddress: '',
  port: '5201',
  protocol: 'tcp',
  ipVersion: 'auto',
  durationSecs: '10',
  intervalSecs: '1',
  parallelStreams: '1',
  targetBandwidthMbps: '',
  tcpMss: '',
  windowSizeKb: '',
  dscp: '',
  label: '',
  location: '',
};

export interface SpeedFormCheck {
  readonly config: SpeedTestConfig | null;
  readonly errors: readonly string[];
  /** Not wrong, but worth knowing. */
  readonly notes: readonly string[];
}

function number(
  text: string,
  min: number,
  max: number,
  what: string,
  errors: string[],
  integer = true,
) {
  const t = text.trim().replace(',', '.');
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || n < min || n > max) {
    errors.push(`${what}: ${min} bis ${max}`);
    return null;
  }
  return n;
}

export function checkSpeedForm(form: SpeedForm): SpeedFormCheck {
  const errors: string[] = [];
  const notes: string[] = [];
  const host = form.serverAddress.trim();
  if (!host) errors.push('Serveradresse angeben');
  else {
    const t = parseTarget(host);
    if (typeof t === 'string') errors.push(t);
    else if (t.addresses !== 1 || host.includes('/') || (t.family === 'v4' && host.includes('-'))) {
      errors.push('Ein einzelner Server ist nötig, kein Netz');
    }
  }
  const port = number(form.port, 1, 65535, 'Port', errors);
  const duration = number(form.durationSecs, 1, 3600, 'Dauer (s)', errors);
  const interval = number(form.intervalSecs, 0.1, 60, 'Intervall (s)', errors, false);
  const streams = number(form.parallelStreams, 1, 128, 'Parallele Streams', errors);
  const bandwidth = number(
    form.targetBandwidthMbps,
    0.001,
    100_000,
    'Zielbandbreite (Mbit/s)',
    errors,
    false,
  );
  const mss = number(form.tcpMss, 88, 9216, 'TCP MSS', errors);
  const windowKb = number(form.windowSizeKb, 1, 1_048_576, 'Fenstergröße (KB)', errors);
  const dscp = number(form.dscp, 0, 63, 'DSCP', errors);
  const protocol = effectiveProtocol(form);
  if (mss !== null && protocol !== 'tcp') errors.push('TCP MSS gilt nur für TCP');
  if (protocol === 'udp' && bandwidth === null) {
    notes.push('UDP ohne Zielbandbreite: iPerf3 sendet dann nur 1 Mbit/s.');
  }
  if (port === null && !errors.some((e) => e.startsWith('Port'))) errors.push('Port angeben');
  const config: SpeedTestConfig = {
    mode: form.mode,
    serverAddress: host,
    port: port ?? 5201,
    protocol,
    ipVersion: form.ipVersion,
    durationSecs: duration ?? 10,
    intervalSecs: interval ?? 1,
    parallelStreams: streams ?? 1,
    targetBandwidthMbps: bandwidth,
    tcpMss: mss,
    windowSizeKb: windowKb,
    dscp,
    label: form.label.trim() || null,
    location: form.location.trim() || null,
  };
  return { config: errors.length === 0 ? config : null, errors, notes };
}

export function formOfConfig(config: SpeedTestConfig): SpeedForm {
  const text = (n: number | null) => (n === null ? '' : String(n));
  return {
    mode: config.mode,
    serverAddress: config.serverAddress,
    port: String(config.port),
    protocol: config.protocol,
    ipVersion: config.ipVersion,
    durationSecs: String(config.durationSecs),
    intervalSecs: String(config.intervalSecs),
    parallelStreams: String(config.parallelStreams),
    targetBandwidthMbps: text(config.targetBandwidthMbps),
    tcpMss: text(config.tcpMss),
    windowSizeKb: text(config.windowSizeKb),
    dscp: text(config.dscp),
    label: config.label ?? '',
    location: config.location ?? '',
  };
}

/** Figures of one direction while it runs. */
export interface DirectionFigures {
  readonly direction: Direction;
  readonly current: number | null;
  readonly avg: number | null;
  readonly max: number | null;
  readonly min: number | null;
}

export interface LiveFigures {
  readonly directions: readonly DirectionFigures[];
  readonly jitterMs: number | null;
  readonly lossPct: number | null;
  readonly retransmits: number | null;
  readonly bytes: number;
  readonly seconds: number;
}

export function liveFigures(points: readonly IntervalPoint[], mode: SpeedTestMode): LiveFigures {
  const directions = directionsOf(mode).map((direction) => {
    const values = points.filter((p) => p.direction === direction).map((p) => p.bps);
    return {
      direction,
      current: values.at(-1) ?? null,
      avg: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
      max: values.length ? Math.max(...values) : null,
      min: values.length ? Math.min(...values) : null,
    };
  });
  const jitter = points.filter((p) => p.jitterMs !== null);
  const withLoss = points.filter((p) => p.lostPackets !== null && p.totalPackets);
  const lost = withLoss.reduce((s, p) => s + (p.lostPackets ?? 0), 0);
  const total = withLoss.reduce((s, p) => s + (p.totalPackets ?? 0), 0);
  const retrans = points.filter((p) => p.retransmits !== null);
  return {
    directions,
    jitterMs: jitter.at(-1)?.jitterMs ?? null,
    lossPct: total > 0 ? (lost / total) * 100 : null,
    retransmits: retrans.length ? retrans.reduce((s, p) => s + (p.retransmits ?? 0), 0) : null,
    bytes: points.reduce((s, p) => s + p.bytes, 0),
    seconds: points.reduce((m, p) => Math.max(m, p.endSec), 0),
  };
}

export const DIRECTION_LABEL: Readonly<Record<Direction, string>> = {
  upload: 'Upload',
  download: 'Download',
};

/** The live chart: bandwidth per direction, and jitter (UDP) or retransmissions (TCP) on the right. */
export function speedChart(
  points: readonly IntervalPoint[],
  mode: SpeedTestMode,
  protocol: Protocol,
): ChartSpec {
  const series: ChartSeries[] = directionsOf(mode).map((direction, i) => ({
    name: DIRECTION_LABEL[direction],
    color: i + 1,
    kind: 'area' as const,
    data: points.filter((p) => p.direction === direction).map((p) => [p.endSec, p.bps] as const),
  }));
  const udp = protocol === 'udp';
  const extra = udp
    ? points.filter((p) => p.jitterMs !== null).map((p) => [p.endSec, p.jitterMs] as const)
    : points.filter((p) => p.retransmits !== null).map((p) => [p.endSec, p.retransmits] as const);
  if (extra.length > 0) {
    series.push({
      name: udp ? 'Jitter' : 'Retransmissions',
      axis: 1,
      color: 4,
      kind: udp ? 'line' : 'bar',
      dashed: udp,
      data: extra,
    });
  }
  return {
    kind: 'line',
    x: 'value',
    xFormat: (v) => `${Math.round(v)} s`,
    live: true,
    axes: [
      { format: (v) => formatBitrate(v), min: 0 },
      udp ? { name: 'ms', format: (v) => formatMs(v), min: 0 } : { name: 'Retr.', min: 0 },
    ],
    series,
  };
}

export function statusText(status: SpeedTestStatus): string {
  return {
    running: 'läuft',
    finished: 'abgeschlossen',
    failed: 'fehlgeschlagen',
    stopped: 'abgebrochen',
  }[status];
}

export function statusKind(status: SpeedTestStatus): StatusKind {
  return ({ running: 'busy', finished: 'online', failed: 'offline', stopped: 'unknown' } as const)[
    status
  ];
}

/** A test as the history table shows it. */
export interface HistoryRow {
  readonly id: number;
  readonly started: string;
  readonly label: string;
  readonly location: string;
  readonly mode: string;
  readonly server: string;
  readonly download: string;
  readonly upload: string;
  readonly jitter: string;
  readonly loss: string;
  readonly retransmits: string;
  readonly transfer: string;
  readonly status: string;
}

export function historyRows(tests: readonly SpeedTestSummary[]): HistoryRow[] {
  return tests.map((t) => ({
    id: t.id,
    started: formatDateTime(t.startedAt),
    label: t.label,
    location: t.location ?? '',
    mode: `${modeLabel(t.config.mode)} ${effectiveProtocol(t.config).toUpperCase()}`,
    server: `${t.config.serverAddress}:${t.config.port}`,
    download: formatBitrate(t.results.downloadBps),
    upload: formatBitrate(t.results.uploadBps),
    jitter: formatMs(t.results.jitterMs),
    loss: formatPercent(t.results.packetLossPct),
    retransmits: t.results.retransmits === null ? '–' : String(t.results.retransmits),
    transfer: formatBytes(t.results.transferBytes),
    status: statusText(t.status),
  }));
}

/** The newest finished test (dashboard). */
export function lastMeasured(tests: readonly SpeedTestSummary[]): SpeedTestSummary | null {
  return tests.find((t) => t.status === 'finished') ?? null;
}

/** Points kept in the frontend for one live test (an hour at 0,1 s, both directions). */
export const MAX_LIVE_POINTS = 72_000;

export function appendPoints(
  points: readonly IntervalPoint[],
  more: readonly IntervalPoint[],
  max = MAX_LIVE_POINTS,
): IntervalPoint[] {
  const all = [...points, ...more];
  return all.length > max ? all.slice(all.length - max) : all;
}
