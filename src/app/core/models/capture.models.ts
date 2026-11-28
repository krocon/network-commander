/** DTOs of the Packet Analyzer. Mirrors src-tauri/src/models/capture.rs. */

export type InterfaceKind =
  'ethernet' | 'wifi' | 'loopback' | 'bluetooth' | 'virtual' | 'extcap' | 'other';

export interface CaptureInterface {
  index: number;
  name: string;
  description: string | null;
  kind: InterfaceKind;
}

export interface CapturePermission {
  status: 'ok' | 'missing' | 'unknown';
  message: string;
  hint: string | null;
}

export interface CaptureInterfacesResult {
  interfaces: CaptureInterface[];
  permission: CapturePermission;
  tsharkVersion: string | null;
  error: string | null;
}

export interface CaptureRequest {
  interface: string;
  captureFilter: string | null;
  name: string | null;
  maxPackets: number | null;
  maxDurationSecs: number | null;
  maxFileMb: number | null;
}

export interface CaptureSummary {
  id: number;
  name: string;
  filePath: string;
  interfaceName: string | null;
  captureFilter: string | null;
  startedAt: number;
  finishedAt: number | null;
  packetCount: number;
  byteCount: number;
  fileSizeBytes: number;
  isLive: boolean;
  running: boolean;
  notes: string | null;
  error: string | null;
  dropped: number | null;
  processId: number | null;
  ownedFile: boolean;
  projectId: number | null;
}

export interface CaptureStats {
  captureId: number;
  packetCount: number;
  packetsPerSec: number;
  bytesPerSec: number;
  droppedPackets: number | null;
  durationSecs: number;
  fileSizeBytes: number;
}

export interface PacketRow {
  number: number;
  timeRel: number;
  timeEpoch: number;
  source: string;
  destination: string;
  protocol: string;
  length: number;
  info: string;
  tcpFlags: string;
  srcPort: number | null;
  dstPort: number | null;
  tcpStream: number | null;
  marked: boolean;
  comment: string | null;
}

export type PacketSort =
  | 'number'
  | 'time'
  | 'source'
  | 'destination'
  | 'protocol'
  | 'length'
  | 'info'
  | 'tcpFlags'
  | 'srcPort'
  | 'dstPort';

export type SortDir = 'asc' | 'desc';

export interface PacketPage {
  captureId: number;
  offset: number;
  total: number;
  totalAll: number;
  rows: PacketRow[];
  displayFilter: string | null;
  indexing: boolean;
  capped: boolean;
}

export interface PacketsAdded {
  captureId: number;
  totalAll: number;
}

export type CaptureExportFormat = 'pcapng' | 'csv' | 'json';
export type ExportScope = 'all' | 'selected' | 'filtered';

export interface ProtocolNode {
  name: string;
  showname: string;
  value: string | null;
  pos: number;
  size: number;
  children: ProtocolNode[];
}

export interface PacketDetail {
  captureId: number;
  frameNumber: number;
  layers: ProtocolNode[];
  bytes: number[];
  truncated: boolean;
  marked: boolean;
  comment: string | null;
}

export interface FilterValidation {
  valid: boolean;
  error: string | null;
}

export interface FilterFieldSuggestion {
  name: string;
  label: string;
  fieldType: string;
}

export interface FilterResult {
  matched: number;
  total: number;
}

export interface TcpConversationStats {
  streamId: number;
  src: string;
  dst: string;
  packets: number;
  bytes: number;
  durationSecs: number;
  handshakeOk: boolean;
  handshakeMs: number | null;
  teardown: 'fin' | 'rst' | 'open';
  retransmissions: number;
  dupAcks: number;
  lostSegments: number;
  avgRttMs: number | null;
  minRttMs: number | null;
  maxRttMs: number | null;
  minWindow: number | null;
  maxWindow: number | null;
  zeroWindowCount: number;
  firstFrame: number;
}

export interface StreamChunk {
  fromClient: boolean;
  hex: string;
  length: number;
}

export interface TcpStreamContent {
  streamId: number;
  client: string | null;
  server: string | null;
  chunks: StreamChunk[];
  clientBytes: number;
  serverBytes: number;
  truncated: boolean;
}

export interface TcpGraphPoint {
  frame: number;
  time: number;
  fromClient: boolean;
  seq: number | null;
  len: number;
  rttMs: number | null;
  window: number | null;
  retransmission: boolean;
  dupAck: boolean;
  lostSegment: boolean;
}

export interface TcpStreamGraphData {
  streamId: number;
  points: TcpGraphPoint[];
}

export interface HierarchyNode {
  protocol: string;
  frames: number;
  bytes: number;
  percent: number;
  children: HierarchyNode[];
}

export type StatsLayer = 'ethernet' | 'ipv4' | 'ipv6' | 'tcp' | 'udp';

export interface EndpointRow {
  address: string;
  port: number | null;
  packets: number;
  bytes: number;
  txPackets: number;
  txBytes: number;
  rxPackets: number;
  rxBytes: number;
}

export interface ConversationRow {
  a: string;
  b: string;
  bToAFrames: number;
  bToABytes: number;
  aToBFrames: number;
  aToBBytes: number;
  frames: number;
  bytes: number;
  relStart: number;
  duration: number;
}

export interface IoPoint {
  start: number;
  end: number;
  frames: number;
  bytes: number;
}

export interface LengthBucket {
  label: string;
  count: number;
  average: number | null;
  percent: number;
}

export interface ExpertEntry {
  severity: 'error' | 'warning' | 'note' | 'chat' | 'comment' | string;
  group: string;
  protocol: string;
  summary: string;
  count: number;
  firstFrame: number;
}

export interface NameCount {
  name: string;
  packets: number;
  bytes: number;
}

export interface TrafficSummary {
  packets: number;
  bytes: number;
  durationSecs: number;
  packetsPerSec: number;
  bitsPerSec: number;
  avgPacketSize: number;
  firstEpoch: number | null;
  topProtocols: NameCount[];
  topTalkers: NameCount[];
}
