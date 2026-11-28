/** Reports & History (= Rust `models/reports.rs`). */

export type HistoryKind =
  'scan' | 'capture' | 'speedTest' | 'monitoringSnapshot' | 'alert' | 'networkChange';

export interface HistoryFilter {
  projectId: number;
  /** Empty = all kinds. */
  kinds: HistoryKind[];
  fromMs: number | null;
  toMs: number | null;
  search: string;
  limit: number;
  offset: number;
}

export interface HistoryItem {
  kind: HistoryKind;
  id: number;
  title: string;
  detail: string;
  timestamp: number;
  fileMissing: boolean;
  refId: number | null;
  refSub: string | null;
}

export interface HistoryPage {
  items: HistoryItem[];
  total: number;
  counts: [HistoryKind, number][];
}

export interface MonitoringSnapshotSummary {
  id: number;
  serverId: number;
  serverName: string;
  capturedAt: number;
  totalHosts: number;
  unavailableHosts: number;
  activeProblems: number;
}

export interface NetworkChange {
  id: number;
  detectedAt: number;
  changeKind: 'device_added' | 'device_removed' | 'port_opened' | 'port_closed' | 'service_changed';
  hostIp: string;
  hostname: string | null;
  detail: string;
  scanAId: number | null;
  scanBId: number;
}

export interface EvolutionPoint {
  t: number;
  scanId: number;
  devices: number;
  openPorts: number;
}

export interface NetworkEvolution {
  points: EvolutionPoint[];
  changes: NetworkChange[];
  devicesAdded: number;
  devicesRemoved: number;
  portsOpened: number;
  portsClosed: number;
  servicesChanged: number;
}

export type ReportFormat = 'pdf' | 'csv' | 'json' | 'xml' | 'pcapng';

export interface ReportSpec {
  title: string;
  projectId: number;
  fromMs: number | null;
  toMs: number | null;
  kinds: HistoryKind[];
  scanIds: number[];
  testIds: number[];
  captureIds: number[];
  compareScans: [number, number] | null;
  compareTests: [number, number] | null;
  format: ReportFormat;
}

export interface ChartImage {
  title: string;
  /** PNG as data URL or plain base64. */
  pngBase64: string;
}

export interface ReportSummary {
  id: number;
  projectId: number;
  title: string;
  reportType: string;
  format: ReportFormat;
  filePath: string | null;
  fileSize: number | null;
  fileMissing: boolean;
  createdAt: number;
}
