/** Network Topology (= Rust `models/topology.rs`). */

export type TopologyDeviceType =
  'router' | 'switch' | 'firewall' | 'server' | 'client' | 'wlan_ap' | 'unknown';

export type TopologyStatus = 'online' | 'offline' | 'warning' | 'unknown';

export type TopologyEvidence = 'traceroute' | 'zabbix' | 'manual';

export interface TopologyQuery {
  scanId: number | null;
  zabbixServerId: number | null;
  useNmap: boolean;
  useZabbix: boolean;
  includeManual: boolean;
  /** Ask Zabbix now instead of the cache. */
  live: boolean;
}

export interface PortBrief {
  port: number;
  protocol: string;
  service: string | null;
}

export interface SavedPosition {
  nodeKey: string;
  x: number;
  y: number;
  locked: boolean;
}

export interface NodeOverride {
  customLabel: string | null;
  deviceType: TopologyDeviceType | null;
  groupName: string | null;
}

export interface TopologyNode {
  key: string;
  label: string;
  deviceType: TopologyDeviceType;
  /** `override`, `zabbix`, `nmap`, `traceroute`, `ports`, `none` */
  deviceTypeSource: string;
  status: TopologyStatus;
  segment: string | null;
  hostGroups: string[];
  /** `nmap`, `traceroute`, `zabbix`, `local` */
  sources: string[];
  ip: string | null;
  ipv6: string | null;
  hostname: string | null;
  mac: string | null;
  vendor: string | null;
  os: string | null;
  openPorts: PortBrief[];
  services: string[];
  monitoringStatus: string | null;
  problemSeverity: number | null;
  zabbixServerId: number | null;
  zabbixHostId: string | null;
  scanId: number | null;
  scanHostId: number | null;
  lastScan: number | null;
  position: SavedPosition | null;
  overridden: NodeOverride;
  notes: string[];
}

export interface TopologyEdge {
  id: string;
  source: string;
  target: string;
  evidence: TopologyEvidence;
  label: string | null;
  details: string[];
  manualId: number | null;
  notes: string | null;
}

export interface TopologyStats {
  nodeCount: number;
  edgeCount: number;
  unconnectedCount: number;
  mergedCount: number;
  byEvidence: { traceroute: number; zabbix: number; manual: number };
  hiddenManual: number;
  tracedHosts: number;
}

export interface TopologyGraph {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  stats: TopologyStats;
  scan: { id: number; label: string; finishedAt: number | null } | null;
  zabbix: { serverId: number; name: string; live: boolean; error: string | null } | null;
}

export interface ManualEdgeDraft {
  sourceKey: string;
  targetKey: string;
  label: string | null;
  notes: string | null;
}
