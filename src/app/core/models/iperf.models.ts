/** DTOs of the Speed Test. Mirrors src-tauri/src/models/iperf.rs. */

export type SpeedTestMode = 'tcpClient' | 'udpClient' | 'reverse' | 'bidirectional';
export type Protocol = 'tcp' | 'udp';
export type IpVersion = 'auto' | 'ipv4' | 'ipv6';
export type Direction = 'upload' | 'download';

export interface SpeedTestConfig {
  mode: SpeedTestMode;
  serverAddress: string;
  port: number;
  protocol: Protocol;
  ipVersion: IpVersion;
  durationSecs: number;
  intervalSecs: number;
  parallelStreams: number;
  targetBandwidthMbps: number | null;
  tcpMss: number | null;
  windowSizeKb: number | null;
  dscp: number | null;
  label: string | null;
  location: string | null;
}

export interface IntervalPoint {
  seq: number;
  startSec: number;
  endSec: number;
  direction: Direction;
  bps: number;
  bytes: number;
  retransmits: number | null;
  jitterMs: number | null;
  lostPackets: number | null;
  totalPackets: number | null;
}

export interface IntervalBatch {
  testId: number;
  points: IntervalPoint[];
}

export type SpeedTestStatus = 'running' | 'finished' | 'failed' | 'stopped';

export interface SpeedTestResults {
  downloadBps: number | null;
  uploadBps: number | null;
  avgBps: number | null;
  maxBps: number | null;
  minBps: number | null;
  jitterMs: number | null;
  packetLossPct: number | null;
  retransmits: number | null;
  transferBytes: number | null;
  durationSecs: number | null;
}

export interface SpeedTestSummary {
  id: number;
  label: string;
  location: string | null;
  config: SpeedTestConfig;
  status: SpeedTestStatus;
  startedAt: number;
  finishedAt: number | null;
  results: SpeedTestResults;
  error: string | null;
  processId: number | null;
  iperfVersion: string | null;
  scheduleId: number | null;
  seriesRunId: string | null;
  projectId: number | null;
}

export interface SpeedTestDetail {
  summary: SpeedTestSummary;
  intervals: IntervalPoint[];
}

export interface SpeedTestProfile {
  id: number;
  name: string;
  config: SpeedTestConfig;
  createdAt: number;
  updatedAt: number;
}

export interface SpeedTestProfileDraft {
  id: number | null;
  name: string;
  config: SpeedTestConfig;
}

export interface ServerRequest {
  bindAddress: string;
  port: number;
  oneOff: boolean;
  exposeConfirmed: boolean;
}

export interface ServerInfo {
  processId: number;
  bindAddress: string;
  port: number;
  oneOff: boolean;
  startedAt: number;
}

export interface SpeedTestSchedule {
  id: number;
  name: string;
  profileId: number;
  location: string | null;
  intervalMins: number;
  enabled: boolean;
  nextRunAt: number;
  lastRunAt: number | null;
  lastTestId: number | null;
  createdAt: number;
}

export interface ScheduleDraft {
  id: number | null;
  name: string;
  profileId: number;
  location: string | null;
  intervalMins: number;
  enabled: boolean;
}

export interface SeriesItem {
  profileId: number;
  serverAddress: string | null;
  location: string | null;
}

export interface SpeedTestSeries {
  id: number;
  name: string;
  pauseSecs: number;
  items: SeriesItem[];
  createdAt: number;
}

export interface SeriesDraft {
  id: number | null;
  name: string;
  pauseSecs: number;
  items: SeriesItem[];
}

export type SeriesRunStatus = 'running' | 'pausing' | 'finished' | 'stopped' | 'failed';

export interface SeriesRun {
  runId: string;
  seriesId: number;
  name: string;
  step: number;
  total: number;
  status: SeriesRunStatus;
  testIds: number[];
  message: string | null;
}

export interface SpeedTestFilter {
  location: string | null;
  server: string | null;
  protocol: Protocol | null;
  fromMs: number | null;
  toMs: number | null;
}

export interface MetricDelta {
  metric: string;
  a: number | null;
  b: number | null;
  delta: number | null;
  deltaPct: number | null;
}

export interface SpeedTestComparison {
  a: SpeedTestDetail;
  b: SpeedTestDetail;
  deltas: MetricDelta[];
}

export interface Stats {
  count: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
}

export interface LocationStats {
  location: string | null;
  runs: number;
  downloadBps: Stats;
  uploadBps: Stats;
  jitterMs: Stats;
  packetLossPct: Stats;
}

export interface PerformancePoint {
  testId: number;
  at: number;
  location: string | null;
  server: string;
  protocol: Protocol;
  downloadBps: number | null;
  uploadBps: number | null;
  jitterMs: number | null;
  packetLossPct: number | null;
}
