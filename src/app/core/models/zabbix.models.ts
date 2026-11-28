/** DTOs of Network Monitoring (Zabbix). Mirrors src-tauri/src/models/zabbix.rs; no secrets. */

export type AuthMode = 'token' | 'credentials';

export interface ZabbixServerDraft {
  id: number | null;
  name: string;
  url: string;
  authMode: AuthMode;
  username: string | null;
  allowInsecureTls: boolean;
  enabled: boolean;
}

export interface ZabbixServer {
  id: number;
  name: string;
  url: string;
  apiEndpoint: string;
  authMode: AuthMode;
  username: string | null;
  allowInsecureTls: boolean;
  enabled: boolean;
  hasSecret: boolean;
  lastStatus: 'online' | 'offline' | 'warning' | 'unknown' | string;
  lastVersion: string | null;
  lastCheckedAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ZabbixConnectionStatus {
  serverId: number;
  ok: boolean;
  version: string | null;
  error: string | null;
  checkedAt: number;
  insecure: boolean;
}

export interface SnmpDetails {
  version: 'v1' | 'v2c' | 'v3' | string;
  communityMasked: string | null;
  securityName: string | null;
  securityLevel: string | null;
  authProtocol: string | null;
  privProtocol: string | null;
  contextName: string | null;
}

export interface ZabbixInterface {
  interfaceId: string;
  kind: 'agent' | 'snmp' | 'ipmi' | 'jmx' | string;
  ip: string | null;
  dns: string | null;
  port: string;
  main: boolean;
  available: 'available' | 'unavailable' | 'unknown' | string;
  error: string | null;
  snmp: SnmpDetails | null;
}

export type DeviceType =
  'router' | 'switch' | 'firewall' | 'accessPoint' | 'server' | 'networkDevice';

export interface ZabbixHost {
  hostId: string;
  host: string;
  name: string;
  monitored: boolean;
  available: 'available' | 'unavailable' | 'unknown' | string;
  ip: string | null;
  dns: string | null;
  deviceType: DeviceType | string;
  groups: string[];
  templates: string[];
  interfaces: ZabbixInterface[];
  segment: string | null;
  snmpVersion: string | null;
  /** Inventory MAC address, normalized. */
  mac: string | null;
}

export interface ZabbixMetric {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  itemKey: string | null;
  clock: number | null;
}

export interface RawItem {
  itemId: string;
  name: string;
  key: string;
  value: string | null;
  units: string;
  clock: number | null;
  valueType: number;
}

export interface HostMetrics {
  hostId: string;
  metrics: ZabbixMetric[];
  items: RawItem[];
}

export interface NamedCount {
  id: string;
  name: string;
  count: number;
}

export interface DiscoveryRule {
  ruleId: string;
  name: string;
  ipRange: string;
  delay: string;
  enabled: boolean;
}

export interface DiscoveredHost {
  dhostId: string;
  ruleId: string;
  ip: string | null;
  up: boolean;
  lastUp: number | null;
  lastDown: number | null;
}

export interface ZabbixDiscovery {
  groups: NamedCount[];
  templates: NamedCount[];
  segments: NamedCount[];
  rules: DiscoveryRule[];
  discovered: DiscoveredHost[];
  notes: string[];
}

export interface InterfaceTraffic {
  hostId: string;
  host: string;
  interface: string;
  inBps: number;
  outBps: number;
}

export interface ZabbixDashboardSummary {
  serverId: number;
  totalHosts: number;
  availableHosts: number;
  unavailableHosts: number;
  problemsBySeverity: number[];
  activeProblems: number;
  networkThroughputBps: number | null;
  cpuUsagePct: number | null;
  memoryUsagePct: number | null;
  interfaceTraffic: InterfaceTraffic[];
  networkLatencyMs: number | null;
  systemAvailabilityPct: number | null;
  refreshedAt: number;
}

export type TimeRange =
  | { kind: 'last15m' }
  | { kind: 'last1h' }
  | { kind: 'last24h' }
  | { kind: 'last7d' }
  | { kind: 'last30d' }
  | { kind: 'custom'; fromTs: number; toTs: number };

export type MetricKind =
  'throughput' | 'cpu' | 'memory' | 'packetErrors' | 'latency' | 'availability';

export interface MetricHistoryQuery {
  hostIds: string[];
  metric: MetricKind;
  range: TimeRange;
}

export interface MetricSeries {
  hostId: string;
  host: string;
  label: string;
  unit: string;
  source: 'history' | 'trend' | string;
  points: [number, number][];
  min: [number, number][];
  max: [number, number][];
  downsampled: boolean;
}

export interface Acknowledge {
  clock: number;
  user: string;
  message: string;
  actions: string[];
}

export interface AlertInfo {
  clock: number;
  step: number;
  mediaType: string | null;
  sendTo: string;
  status: 'sent' | 'failed' | 'pending' | string;
  error: string | null;
}

export interface ZabbixProblem {
  eventId: string;
  triggerId: string;
  hostId: string | null;
  hostName: string | null;
  name: string;
  severity: number;
  clock: number;
  rClock: number | null;
  acknowledged: boolean;
  acknowledges: Acknowledge[];
  alerts: AlertInfo[];
  expression: string | null;
  manualClose: boolean;
  opdata: string | null;
}

export interface ProblemFilter {
  minSeverity: number | null;
  hostId: string | null;
  unacknowledgedOnly: boolean;
}

export interface AcknowledgeRequest {
  eventIds: string[];
  message: string;
  close: boolean;
  changeSeverity: number | null;
}

export interface MediaTypeInfo {
  id: string;
  name: string;
  kind: 'email' | 'script' | 'sms' | 'webhook' | 'other' | string;
  enabled: boolean;
}

export interface ActionInfo {
  id: string;
  name: string;
  enabled: boolean;
  eventSource: string;
}

export interface ZabbixIntegrations {
  mediaTypes: MediaTypeInfo[];
  actions: ActionInfo[];
  permissionNote: string | null;
}
