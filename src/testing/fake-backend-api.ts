import { BackendApi } from '../app/core/api/backend-api';
import { AppError } from '../app/core/errors/app-error';
import {
  IDLE_PORT_SCAN,
  IDLE_STATE,
  LanDevice,
  LanInterface,
  LanScanOptions,
  LanScanState,
  PortScanSpec,
  PortScanState,
  SystemInfo,
} from '../app/core/models/models';

/** A device with sensible defaults. */
export function device(ip: string | null, change: Partial<LanDevice> = {}): LanDevice {
  return {
    ipv4: ip,
    ipv6Local: [],
    ipv6Global: [],
    mac: null,
    vendor: null,
    randomMac: false,
    hostname: null,
    dnsName: null,
    mdnsName: null,
    netbiosName: null,
    netbiosGroup: null,
    openPorts: null,
    pingMs: null,
    isSelf: false,
    isGateway: false,
    ...change,
  };
}

/** An interface of a /24 with sensible defaults. */
export function iface(
  name: string,
  address: string,
  change: Partial<LanInterface> = {},
): LanInterface {
  const net = address.split('.').slice(0, 3).join('.');
  return {
    name,
    hardwarePort: null,
    mac: null,
    address,
    prefix: 24,
    netmask: '255.255.255.0',
    gateway: null,
    isDefault: false,
    first: `${net}.1`,
    last: `${net}.254`,
    ...change,
  };
}

/** A finished scan of 192.168.178.0/24 with `devices`. */
export function scanState(devices: LanDevice[], change: Partial<LanScanState> = {}): LanScanState {
  return {
    ...IDLE_STATE,
    scanId: 1,
    phase: 'done',
    progress: 1,
    network: {
      interface: 'en0',
      address: '192.168.178.20',
      prefix: 24,
      first: '192.168.178.1',
      last: '192.168.178.254',
      gateway: '192.168.178.1',
      mac: 'AA:BB:CC:00:11:22',
    },
    devices,
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_004_000,
    ...change,
  };
}

/**
 * The backend for tests: answers from its fields, records every command in `commands`, and
 * delivers events on `emitLanState`. Set `failure` to make the next command reject.
 */
export class FakeBackendApi extends BackendApi {
  available = true;
  commands: string[] = [];
  failure: AppError | null = null;

  settings: unknown = null;
  saved: object[] = [];
  savedFiles: { name: string; content: string }[] = [];
  /** Every text put into the clipboard. */
  copied: string[] = [];
  info: SystemInfo = {
    appVersion: '0.1.0',
    os: 'macos',
    arch: 'aarch64',
    dataDir: '/data',
    settingsPath: '/data/settings.json',
    scanSupported: true,
    locale: 'de-DE',
  };
  /** The languages told to the backend, in order. */
  languages: string[] = [];
  interfaces: LanInterface[] = [
    iface('en0', '192.168.178.20', {
      hardwarePort: 'Wi-Fi',
      mac: '12:E4:26:6C:7B:A9',
      gateway: '192.168.178.1',
      isDefault: true,
    }),
    iface('en7', '10.0.0.5', { hardwarePort: 'USB LAN' }),
  ];
  /** Every `lan_scan_start` with its options. */
  starts: LanScanOptions[] = [];
  state: LanScanState = IDLE_STATE;
  /** What `lan_scan_start` answers; the running first state of a scan by default. */
  startState: LanScanState | null = null;

  /** Every `lan_port_scan_start` with device and spec. */
  portScans: { ip: string; spec: PortScanSpec }[] = [];
  portScan: PortScanState = IDLE_PORT_SCAN;

  private lanHandlers = new Set<(state: LanScanState) => void>();
  private portHandlers = new Set<(state: PortScanState) => void>();

  private answer<T>(command: string, value: () => T): Promise<T> {
    this.commands.push(command);
    if (this.failure) {
      const failure = this.failure;
      this.failure = null;
      return Promise.reject(failure);
    }
    return Promise.resolve(value());
  }

  systemInfo = () => this.answer('system_info', () => this.info);
  setWindowChrome = (color: string, dark: boolean | null) =>
    this.answer(`chrome ${color} ${dark}`, () => undefined);

  /** Recorded, but neither in `commands` nor failing: it runs before scans. */
  setLanguage = (language: string) => {
    this.languages.push(language);
    return Promise.resolve();
  };

  loadSettings = () => this.answer('settings_load', () => this.settings);
  saveSettings = (settings: object) =>
    this.answer('settings_save', () => {
      this.saved.push(settings);
    });

  saveTextFile = (name: string, content: string) =>
    this.answer(`file_save_text ${name}`, () => {
      this.savedFiles.push({ name, content });
      return `/tmp/${name}`;
    });

  copyText = (text: string) =>
    this.answer('clipboard_write_text', () => {
      this.copied.push(text);
    });

  private menuHandlers = new Set<(id: string) => void>();
  onMenuAction = (handler: (id: string) => void) => {
    this.menuHandlers.add(handler);
    return Promise.resolve(() => void this.menuHandlers.delete(handler));
  };

  /** Delivers `menu://action` like the backend does. */
  emitMenuAction(id: string): void {
    for (const handler of this.menuHandlers) handler(id);
  }

  lanInterfaces = () => this.answer('lan_interfaces', () => this.interfaces);
  lanScanStart = (options: LanScanOptions) =>
    this.answer(`lan_scan_start ${options.interface}`, () => {
      this.starts.push(options);
      this.state = this.startState ?? {
        ...scanState([], { phase: 'discovering', progress: 0, finishedAt: null }),
        scanId: this.state.scanId + 1,
      };
      return this.state;
    });
  lanScanStop = () =>
    this.answer('lan_scan_stop', () => {
      this.state = { ...this.state, phase: 'stopped' };
      return this.state;
    });
  lanScanClear = () =>
    this.answer('lan_scan_clear', () => {
      this.state = { ...IDLE_STATE, scanId: this.state.scanId };
      return this.state;
    });
  lanScanState = () => this.answer('lan_scan_state', () => this.state);
  onLanState = (handler: (state: LanScanState) => void) => {
    this.lanHandlers.add(handler);
    return Promise.resolve(() => void this.lanHandlers.delete(handler));
  };

  portScanStart = (ip: string, spec: PortScanSpec) =>
    this.answer(`lan_port_scan_start ${ip} ${spec.kind}`, () => {
      this.portScans.push({ ip, spec });
      this.portScan = {
        ...IDLE_PORT_SCAN,
        scanId: this.portScan.scanId + 1,
        ip,
        label: spec.kind,
        total: 100,
        running: true,
        startedAt: 1_700_000_000_000,
      };
      return this.portScan;
    });
  portScanStop = () =>
    this.answer('lan_port_scan_stop', () => {
      this.portScan = { ...this.portScan, running: false, stopped: this.portScan.running };
      return this.portScan;
    });
  portScanState = () => this.answer('lan_port_scan_state', () => this.portScan);
  onPortScan = (handler: (state: PortScanState) => void) => {
    this.portHandlers.add(handler);
    return Promise.resolve(() => void this.portHandlers.delete(handler));
  };

  /** Delivers `lan://ports` like the backend does. */
  emitPortScan(state: PortScanState): void {
    this.portScan = state;
    for (const handler of this.portHandlers) handler(state);
  }

  /** Delivers `lan://state` like the backend does. */
  emitLanState(state: LanScanState): void {
    this.state = state;
    for (const handler of this.lanHandlers) handler(state);
  }
}
