/** DTOs of the backend. Mirrors src-tauri/src/models.rs. */

export interface SystemInfo {
  appVersion: string;
  os: string;
  arch: string;
  dataDir: string;
  settingsPath: string;
  /** The LAN scan works on this system (macOS for now). */
  scanSupported: boolean;
  /** The language of the system (`en-US`, `de-DE`); `null` when it cannot be read. */
  locale: string | null;
}

/** A network interface with an IPv4 address that can be scanned. */
export interface LanInterface {
  /** `en0` */
  name: string;
  /** What the system calls it: `Wi-Fi`. */
  hardwarePort: string | null;
  mac: string | null;
  address: string;
  prefix: number;
  /** `255.255.255.0` */
  netmask: string;
  gateway: string | null;
  /** The interface of the default route. */
  isDefault: boolean;
  /** The range a scan without a chosen one covers. */
  first: string;
  last: string;
}

/** A range of addresses to scan. */
export interface LanRange {
  first: string;
  last: string;
}

/** What a scan covers; `null` = automatic. */
export interface LanScanOptions {
  interface: string | null;
  range: LanRange | null;
  /** Check the common TCP ports of every device. */
  ports: boolean;
  /** More ports to check with the common ones (ports found by port scans before). */
  extraPorts: number[];
  /** Keep the devices of the last scan of the same network and update them (live scan). */
  keep: boolean;
}

/** The network a scan covers. */
export interface LanNetwork {
  interface: string;
  /** This computer's address on it. */
  address: string;
  prefix: number;
  /** First and last address probed. */
  first: string;
  last: string;
  gateway: string | null;
  /** This computer's MAC address on the interface. */
  mac: string | null;
}

/** One device of the local network. */
export interface LanDevice {
  ipv4: string | null;
  /** Link-local IPv6 addresses (`fe80::/10`). */
  ipv6Local: string[];
  /** Every other unicast IPv6 address (global and unique local). */
  ipv6Global: string[];
  /** `AA:BB:CC:00:11:22` */
  mac: string | null;
  vendor: string | null;
  /** A locally administered (private, random) MAC address: it has no vendor. */
  randomMac: boolean;
  /** The best name: DNS, else mDNS, else NetBIOS. */
  hostname: string | null;
  dnsName: string | null;
  mdnsName: string | null;
  netbiosName: string | null;
  netbiosGroup: string | null;
  /** Open TCP ports of the common list; `null`: not checked (yet). */
  openPorts: number[] | null;
  /** Round trip of the first ICMP echo reply; `null`: it did not answer ping. */
  pingMs: number | null;
  isSelf: boolean;
  isGateway: boolean;
}

export type LanPhase = 'idle' | 'discovering' | 'resolving' | 'done' | 'stopped' | 'failed';

/** Everything the frontend shows of the scan; arrives whole as `lan://state`. */
export interface LanScanState {
  scanId: number;
  phase: LanPhase;
  /** 0 … 1 */
  progress: number;
  network: LanNetwork | null;
  /** By IPv4 address, devices with IPv6 only at the end. */
  devices: LanDevice[];
  startedAt: number | null;
  finishedAt: number | null;
  /** What limited the result (no ping, hidden ARP table …). */
  hints: string[];
  error: string | null;
}

export const IDLE_STATE: LanScanState = {
  scanId: 0,
  phase: 'idle',
  progress: 0,
  network: null,
  devices: [],
  startedAt: null,
  finishedAt: null,
  hints: [],
  error: null,
};

/** Which ports a port scan of one device covers. */
export type PortScanSpec =
  /** The `top` ports Nmap finds open most often, and the `extra` ports (found before). */
  | { kind: 'common'; top: number; extra: number[] }
  /** 1 … 65535 */
  | { kind: 'all' }
  /** `80, 443, 1000-1100` */
  | { kind: 'list'; list: string };

/** The port scan of one device; arrives whole as `lan://ports`. */
export interface PortScanState {
  /** Counts up with every port scan. */
  scanId: number;
  ip: string | null;
  /** What was scanned, in words (`die 1000 häufigsten Ports`). */
  label: string;
  total: number;
  done: number;
  /** Open ports found so far, sorted. */
  open: number[];
  running: boolean;
  /** Ended by the user before all ports were tried. */
  stopped: boolean;
  startedAt: number | null;
  finishedAt: number | null;
}

export const IDLE_PORT_SCAN: PortScanState = {
  scanId: 0,
  ip: null,
  label: '',
  total: 0,
  done: 0,
  open: [],
  running: false,
  stopped: false,
  startedAt: null,
  finishedAt: null,
};
