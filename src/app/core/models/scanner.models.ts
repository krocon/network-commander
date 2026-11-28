/** DTOs of the Network Scanner. Mirrors src-tauri/src/models/scanner.rs. */
import { ProcessProgress } from './models';

export type ScanType =
  'discovery' | 'tcpSyn' | 'tcpConnect' | 'udp' | 'ack' | 'fin' | 'null' | 'xmas';

export type TimingTemplate = 'T0' | 'T1' | 'T2' | 'T3' | 'T4' | 'T5';

export interface ScanRequest {
  label: string | null;
  targets: string[];
  scanType: ScanType;
  portRange: string | null;
  serviceDetection: boolean;
  osDetection: boolean;
  timing: TimingTemplate;
  maxParallelism: number | null;
  hostTimeoutSecs: number | null;
  excludedHosts: string[];
  excludedPorts: string | null;
  /** NSE script names or categories. */
  scripts: string[];
  /** `--script-args`, key → value. */
  scriptArgs: Record<string, string>;
  traceroute: boolean;
  authorizedConfirmed: boolean;
  intrusiveConfirmed: boolean;
}

export type ScanStatus = 'running' | 'finished' | 'failed' | 'stopped';

export interface ScanSummary {
  id: number;
  label: string;
  targets: string[];
  request: ScanRequest;
  status: ScanStatus;
  startedAt: number;
  finishedAt: number | null;
  /** Addresses Nmap scanned (up and down). */
  hostCount: number;
  onlineCount: number;
  openPortCount: number;
  nmapVersion: string | null;
  commandLine: string;
  error: string | null;
  processId: number | null;
  progress: ProcessProgress | null;
  hasRawXml: boolean;
  projectId: number | null;
}

export type ServiceCategory = 'web' | 'ssh' | 'database' | 'ftpMail' | 'sslTls' | 'other';

export interface ScriptResult {
  id: string;
  output: string;
}

export interface ScanPort {
  port: number;
  protocol: string;
  state: string;
  reason: string | null;
  serviceName: string | null;
  product: string | null;
  version: string | null;
  extraInfo: string | null;
  tunnel: string | null;
  category: ServiceCategory;
  cpe: string[];
  scripts: ScriptResult[];
}

export interface OsMatch {
  name: string;
  accuracy: number;
  vendor: string | null;
  family: string | null;
  generation: string | null;
  deviceType: string | null;
}

export interface TraceHop {
  ttl: number;
  ip: string;
  host: string | null;
  rttMs: number | null;
}

export interface ScanHost {
  id: number;
  ip: string | null;
  ipv6: string | null;
  hostname: string | null;
  status: string;
  reason: string | null;
  mac: string | null;
  vendor: string | null;
  osName: string | null;
  osVersion: string | null;
  osAccuracy: number | null;
  deviceType: string | null;
  segment: string | null;
  openPortCount: number;
  lastSeen: number;
  ports: ScanPort[];
  osMatches: OsMatch[];
  scripts: ScriptResult[];
  trace: TraceHop[];
}

export interface ScanDetail {
  summary: ScanSummary;
  hosts: ScanHost[];
}

/** A scan request without targets and confirmations. */
export interface ProfileOptions {
  scanType: ScanType;
  portRange: string | null;
  serviceDetection: boolean;
  osDetection: boolean;
  timing: TimingTemplate;
  maxParallelism: number | null;
  hostTimeoutSecs: number | null;
  excludedPorts: string | null;
  scripts: string[];
  scriptArgs: Record<string, string>;
  traceroute: boolean;
}

export interface ScanProfile {
  /** `builtin:<slug>` or `user:<id>`. */
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  options: ProfileOptions;
  createdAt: number;
  updatedAt: number;
}

export interface ProfileDraft {
  id: string | null;
  name: string;
  description: string;
  options: ProfileOptions;
}

export interface ProfileImport {
  imported: ScanProfile[];
  warnings: string[];
}

export interface NseScript {
  name: string;
  categories: string[];
  description: string | null;
}

export interface NseCatalog {
  scriptsDir: string | null;
  scripts: NseScript[];
}

export interface DiffHost {
  key: string;
  hostname: string | null;
  mac: string | null;
  openPorts: number;
}

export interface DiffPort {
  port: number;
  protocol: string;
  service: string | null;
}

export interface PortChange {
  port: number;
  protocol: string;
  before: string;
  after: string;
}

export interface HostChange {
  host: DiffHost;
  opened: DiffPort[];
  closed: DiffPort[];
  stateChanges: PortChange[];
  serviceChanges: PortChange[];
  osBefore: string | null;
  osAfter: string | null;
  osChanged: boolean;
}

export interface HostMove {
  mac: string;
  before: string;
  after: string;
}

export interface ScanDiff {
  scanA: ScanSummary;
  scanB: ScanSummary;
  added: DiffHost[];
  removed: DiffHost[];
  changed: HostChange[];
  moved: HostMove[];
  unchanged: number;
}
