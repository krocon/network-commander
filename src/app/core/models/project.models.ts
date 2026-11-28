/** Projects, dashboard snapshot and global search (= Rust `models/project.rs`). */

export interface Project {
  id: number;
  name: string;
  description: string | null;
  /** `chart-1` … `chart-8` */
  colorToken: string | null;
  createdAt: number;
  updatedAt: number;
  scanCount: number;
  speedTestCount: number;
  captureCount: number;
  zabbixServerIds: number[];
  isDefault: boolean;
}

export interface ProjectDraft {
  id: number | null;
  name: string;
  description: string | null;
  colorToken: string | null;
  zabbixServerIds: number[];
}

export interface DashboardKpis {
  totalDevices: number | null;
  onlineDevices: number | null;
  offlineDevices: number | null;
  openPorts: number | null;
  activeAlerts: number | null;
  currentBandwidthBps: number | null;
  averageLatencyMs: number | null;
  lastScanAt: number | null;
  /** `[key, text]`: where a KPI comes from. */
  sources: [string, string][];
}

export interface TimePoint {
  t: number;
  v: number;
}

export interface NamedSeries {
  name: string;
  points: TimePoint[];
}

export interface NamedValue {
  name: string;
  value: number;
}

export interface TrafficBar {
  name: string;
  inBps: number;
  outBps: number;
}

export interface HealthPart {
  key: string;
  label: string;
  value: number;
  detail: string;
}

export interface HealthScore {
  score: number | null;
  parts: HealthPart[];
}

export interface RecentAnalysis {
  kind: 'scan' | 'capture' | 'speedTest' | string;
  id: number;
  title: string;
  detail: string;
  timestamp: number;
}

export interface DashboardSnapshot {
  projectId: number;
  kpis: DashboardKpis;
  networkTraffic: TrafficBar[];
  bandwidthHistory: NamedSeries[];
  deviceAvailability: NamedSeries[];
  protocolDistribution: NamedValue[];
  openPortsDistribution: NamedValue[];
  networkHealth: HealthScore;
  performanceHistory: NamedSeries[];
  recentAnalyses: RecentAnalysis[];
  zabbixNote: string | null;
  generatedAt: number;
}

export interface GlobalSearchHit {
  kind: 'device' | 'service' | 'scan' | 'capture' | 'speedTest' | 'zabbixHost' | string;
  title: string;
  detail: string;
  id: number;
  subId: string | null;
}
