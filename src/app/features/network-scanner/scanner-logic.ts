/**
 * Pure logic of the Network Scanner: the form, its checks (the same rules as
 * `src-tauri/src/services/nmap_service.rs`, which checks again), the argument preview, the rows and
 * filters of the result table. The backend decides; this only answers early and explains.
 */
import {
  ScanHost,
  ScanPort,
  ScanRequest,
  ScanStatus,
  ScanType,
  ServiceCategory,
  TimingTemplate,
} from '../../core/models/scanner.models';
import { StatusKind } from '../../shared/status-badge';
import { formatDateTime } from '../../shared/format';

export interface ScanTypeInfo {
  readonly id: ScanType;
  readonly label: string;
  readonly flag: string;
  /** Needs administrator/root rights (raw sockets, on Windows Npcap). */
  readonly privileged: boolean;
  /** May disturb the network; needs a confirmation. */
  readonly intrusive: boolean;
  readonly description: string;
}

export const SCAN_TYPES: readonly ScanTypeInfo[] = [
  {
    id: 'discovery',
    label: 'Host Discovery',
    flag: '-sn',
    privileged: false,
    intrusive: false,
    description: 'Welche Geräte antworten – ohne Portscan.',
  },
  {
    id: 'tcpConnect',
    label: 'TCP Connect',
    flag: '-sT',
    privileged: false,
    intrusive: false,
    description: 'Vollständiger TCP-Verbindungsaufbau; braucht keine besonderen Rechte.',
  },
  {
    id: 'tcpSyn',
    label: 'TCP SYN',
    flag: '-sS',
    privileged: true,
    intrusive: false,
    description: 'Halboffener Scan, schnell und unauffälliger; braucht Raw Sockets.',
  },
  {
    id: 'udp',
    label: 'UDP',
    flag: '-sU',
    privileged: true,
    intrusive: true,
    description: 'UDP-Dienste (DNS, SNMP, DHCP …); langsam.',
  },
  {
    id: 'ack',
    label: 'TCP ACK',
    flag: '-sA',
    privileged: true,
    intrusive: true,
    description: 'Prüft Firewall-Regeln (gefiltert/ungefiltert).',
  },
  {
    id: 'fin',
    label: 'TCP FIN',
    flag: '-sF',
    privileged: true,
    intrusive: true,
    description: 'Ungewöhnliche Pakete, um einfache Filter zu umgehen.',
  },
  {
    id: 'null',
    label: 'TCP NULL',
    flag: '-sN',
    privileged: true,
    intrusive: true,
    description: 'Pakete ohne Flags.',
  },
  {
    id: 'xmas',
    label: 'TCP Xmas',
    flag: '-sX',
    privileged: true,
    intrusive: true,
    description: 'FIN, PSH und URG gesetzt.',
  },
];

export function scanTypeInfo(id: ScanType): ScanTypeInfo {
  return SCAN_TYPES.find((t) => t.id === id) ?? SCAN_TYPES[1];
}

export const TIMINGS: readonly { id: TimingTemplate; label: string }[] = [
  { id: 'T0', label: 'T0 – paranoid' },
  { id: 'T1', label: 'T1 – sneaky' },
  { id: 'T2', label: 'T2 – polite' },
  { id: 'T3', label: 'T3 – normal' },
  { id: 'T4', label: 'T4 – aggressive' },
  { id: 'T5', label: 'T5 – insane' },
];

export const MAX_TARGETS = 64;
export const MAX_ADDRESSES = 65_536;
export const LARGE_NETWORK = 1024;

export type TargetFamily = 'v4' | 'v6' | 'name';

export interface ParsedTarget {
  readonly text: string;
  readonly family: TargetFamily;
  readonly addresses: number;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv6(text: string): boolean {
  if (!/^[0-9a-fA-F:.]+$/.test(text) || !text.includes(':')) return false;
  const doubles = text.split('::').length - 1;
  if (doubles > 1) return false;
  const parts = text.split(':');
  if (parts.some((p) => p.length > 4 && !IPV4.test(p))) return false;
  return doubles === 1 ? parts.length <= 8 : parts.length === 8;
}

function isHostname(text: string): boolean {
  return (
    text.length <= 253 &&
    /[a-zA-Z]/.test(text) &&
    text.split('.').every((label) => /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
  );
}

/** One target or the reason it is refused. */
export function parseTarget(raw: string): ParsedTarget | string {
  const text = raw.trim();
  if (!text) return 'Ziel ist leer';
  if (text.length > 255) return 'Ziel ist zu lang';
  if (text.startsWith('-')) return `Ziel darf nicht mit „-“ beginnen: ${text}`;
  if (!/^[a-zA-Z0-9.:/%-]+$/.test(text)) return `unzulässige Zeichen: ${text}`;
  const [addr, prefixText, ...rest] = text.split('/');
  if (rest.length > 0) return `ungültiges Ziel: ${text}`;
  const prefix = prefixText === undefined ? null : Number(prefixText);
  if (prefixText !== undefined && (!/^\d+$/.test(prefixText) || !Number.isInteger(prefix))) {
    return `ungültige Netzmaske: ${text}`;
  }
  const range = /^(.+\.)(\d{1,3})-(\d{1,3})$/.exec(addr);
  if (range && prefix === null) {
    const start = Number(range[2]);
    const end = Number(range[3]);
    if (!IPV4.test(range[1] + range[2]) || end > 255) return `ungültiger Adressbereich: ${text}`;
    if (end < start) return `Bereich endet vor seinem Anfang: ${text}`;
    return { text, family: 'v4', addresses: end - start + 1 };
  }
  if (IPV4.test(addr)) {
    const p = prefix ?? 32;
    if (p < 16 || p > 32) return `IPv4-Netz zu groß oder ungültig (höchstens /16): ${text}`;
    return { text, family: 'v4', addresses: 2 ** (32 - p) };
  }
  const [v6, zone] = addr.split('%');
  if (isIpv6(v6)) {
    if (zone !== undefined && !/^[a-zA-Z0-9]{1,32}$/.test(zone)) return `ungültige Zone: ${text}`;
    const p = prefix ?? 128;
    if (p < 112 || p > 128) return `IPv6-Netz zu groß oder ungültig (höchstens /112): ${text}`;
    return { text, family: 'v6', addresses: 2 ** (128 - p) };
  }
  if (prefix === null && zone === undefined && isHostname(addr)) {
    return { text, family: 'name', addresses: 1 };
  }
  return `kein gültiges Ziel (IP-Adresse, Netz oder Hostname): ${text}`;
}

/** The words of a target field: separated by blanks, commas or line breaks. */
export function splitTargets(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** The reason a port list is refused, `null` when Nmap can take it. */
export function portError(raw: string): string | null {
  const text = raw.trim();
  if (!text) return 'Portliste ist leer';
  if (text.length > 512) return 'Portliste ist zu lang';
  for (const item of text.split(',')) {
    const m = /^(?:[TUS]:)?(\d{1,5})(?:-(\d{1,5}))?$/.exec(item);
    if (!m) return `ungültiger Eintrag „${item}“`;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b > 65535 || a > 65535) return `Port außerhalb 1–65535 in „${item}“`;
    if (b < a) return `Bereich endet vor seinem Anfang: ${item}`;
  }
  return null;
}

/** What the form holds: text as typed. */
export interface ScanForm {
  readonly label: string;
  readonly targets: string;
  readonly scanType: ScanType;
  readonly ports: string;
  readonly serviceDetection: boolean;
  readonly osDetection: boolean;
  readonly timing: TimingTemplate;
  readonly maxParallelism: string;
  readonly hostTimeoutSecs: string;
  readonly excludedHosts: string;
  readonly excludedPorts: string;
  readonly scripts: readonly string[];
  /** `key=value`, one per line or separated by blanks. */
  readonly scriptArgs: string;
  readonly traceroute: boolean;
  readonly authorized: boolean;
}

export const DEFAULT_FORM: ScanForm = {
  label: '',
  targets: '',
  scanType: 'tcpConnect',
  ports: '',
  serviceDetection: true,
  osDetection: false,
  timing: 'T3',
  maxParallelism: '',
  hostTimeoutSecs: '',
  excludedHosts: '',
  excludedPorts: '',
  scripts: [],
  scriptArgs: '',
  traceroute: false,
  authorized: false,
};

/** `key=value` words into a map, with what is wrong (same rules as the backend). */
export function parseScriptArgs(text: string): { args: Record<string, string>; errors: string[] } {
  const args: Record<string, string> = {};
  const errors: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const at = word.indexOf('=');
    const key = at < 0 ? word : word.slice(0, at);
    const value = at < 0 ? '' : word.slice(at + 1);
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(key) || !/^[A-Za-z0-9._:/@%+-]{0,256}$/.test(value)) {
      errors.push(`ungültiges Skript-Argument: ${word}`);
    } else {
      args[key] = value;
    }
  }
  if (Object.keys(args).length > 32) errors.push('höchstens 32 Skript-Argumente');
  return { args, errors };
}

export function scriptArgsText(args: Record<string, string>): string {
  return Object.entries(args)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
}

export interface FormCheck {
  /** `null` while something is wrong. */
  readonly request: ScanRequest | null;
  /** Reasons, for the user. */
  readonly errors: readonly string[];
  readonly addresses: number;
  /** Why the scan needs the second confirmation; empty = it does not. */
  readonly intrusive: readonly string[];
  readonly privileged: boolean;
}

const INTRUSIVE_SCRIPT_CATEGORIES = [
  'intrusive',
  'vuln',
  'exploit',
  'brute',
  'dos',
  'malware',
  'fuzzer',
];

function optionalNumber(text: string, min: number, max: number, what: string, errors: string[]) {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  if (!/^\d+$/.test(t) || n < min || n > max) {
    errors.push(`${what} zwischen ${min} und ${max}`);
    return null;
  }
  return n;
}

/** The request of a form with everything that is wrong with it. */
export function checkForm(form: ScanForm): FormCheck {
  const errors: string[] = [];
  const words = splitTargets(form.targets);
  if (words.length === 0) errors.push('Mindestens ein Ziel angeben');
  if (words.length > MAX_TARGETS) errors.push(`Höchstens ${MAX_TARGETS} Ziele`);
  const parsed: ParsedTarget[] = [];
  for (const w of words.slice(0, MAX_TARGETS)) {
    const t = parseTarget(w);
    if (typeof t === 'string') errors.push(t);
    else parsed.push(t);
  }
  const v4 = parsed.some((t) => t.family === 'v4');
  const v6 = parsed.some((t) => t.family === 'v6');
  if (v4 && v6) errors.push('IPv4- und IPv6-Ziele bitte getrennt scannen');
  const addresses = parsed.reduce((sum, t) => sum + t.addresses, 0);
  if (addresses > MAX_ADDRESSES)
    errors.push(`Zu viele Adressen (${addresses}); höchstens ${MAX_ADDRESSES}`);

  const excluded = splitTargets(form.excludedHosts);
  for (const w of excluded) {
    const t = parseTarget(w);
    if (typeof t === 'string') errors.push(`Ausschluss: ${t}`);
    else if ((v6 && t.family === 'v4') || (!v6 && t.family === 'v6')) {
      errors.push(`Ausschluss ${w}: andere IP-Version als die Ziele`);
    }
  }
  const discovery = form.scanType === 'discovery';
  const ports = form.ports.trim();
  if (ports) {
    const e = portError(ports);
    if (e) errors.push(`Ports: ${e}`);
  }
  const excludedPorts = form.excludedPorts.trim();
  if (excludedPorts) {
    const e = portError(excludedPorts);
    if (e) errors.push(`Ausgeschlossene Ports: ${e}`);
  }
  if (discovery && (ports || form.serviceDetection || form.osDetection || excludedPorts)) {
    errors.push('Host Discovery prüft keine Ports: Ports, Service- und OS-Erkennung abwählen');
  }
  const scriptArgs = parseScriptArgs(form.scriptArgs);
  errors.push(...scriptArgs.errors);
  if (form.scripts.includes('all')) errors.push('„all“ würde jedes NSE-Skript starten');
  if (form.scripts.length > 32) errors.push('höchstens 32 NSE-Skripte');
  const parallel = optionalNumber(form.maxParallelism, 1, 1024, 'Parallelisierung', errors);
  const timeout = optionalNumber(form.hostTimeoutSecs, 1, 86_400, 'Host-Timeout (s)', errors);
  if (!form.authorized) errors.push('Bestätigen, dass diese Netzwerke gescannt werden dürfen');

  const type = scanTypeInfo(form.scanType);
  const intrusive: string[] = [];
  if (form.timing === 'T4' || form.timing === 'T5')
    intrusive.push(`aggressives Timing ${form.timing}`);
  if (type.intrusive) intrusive.push(`Scan-Typ ${type.label} (${type.flag})`);
  if (form.osDetection) intrusive.push('OS-Erkennung');
  if (addresses > LARGE_NETWORK) intrusive.push(`${addresses} Adressen (größer als /22)`);
  if (form.scripts.some((s) => INTRUSIVE_SCRIPT_CATEGORIES.includes(s))) {
    intrusive.push('NSE-Skripte der Kategorien intrusive/vuln/exploit/brute/dos');
  }

  const request: ScanRequest = {
    label: form.label.trim() || null,
    targets: words,
    scanType: form.scanType,
    portRange: ports || null,
    serviceDetection: !discovery && form.serviceDetection,
    osDetection: !discovery && form.osDetection,
    timing: form.timing,
    maxParallelism: parallel,
    hostTimeoutSecs: timeout,
    excludedHosts: excluded,
    excludedPorts: excludedPorts || null,
    scripts: [...form.scripts],
    scriptArgs: scriptArgs.args,
    traceroute: form.traceroute,
    authorizedConfirmed: form.authorized,
    intrusiveConfirmed: false,
  };
  return {
    request: errors.length === 0 ? request : null,
    errors,
    addresses,
    intrusive,
    privileged: type.privileged || form.osDetection || form.traceroute,
  };
}

/** The Nmap arguments the backend will build (display only; the backend builds them itself). */
export function previewArgs(request: ScanRequest): string[] {
  const v6 = request.targets.some((t) => {
    const p = parseTarget(t);
    return typeof p !== 'string' && p.family === 'v6';
  });
  const args = [scanTypeInfo(request.scanType).flag];
  if (v6) args.push('-6');
  if (request.portRange) args.push('-p', request.portRange);
  if (request.serviceDetection) args.push('-sV');
  if (request.osDetection) args.push('-O', '--osscan-limit');
  args.push(`-${request.timing}`);
  if (request.maxParallelism !== null)
    args.push('--max-parallelism', String(request.maxParallelism));
  if (request.hostTimeoutSecs !== null) args.push('--host-timeout', `${request.hostTimeoutSecs}s`);
  if (request.excludedHosts.length > 0) args.push('--exclude', request.excludedHosts.join(','));
  if (request.excludedPorts) args.push('--exclude-ports', request.excludedPorts);
  if (request.scripts.length > 0) args.push(`--script=${request.scripts.join(',')}`);
  const scriptArgs = scriptArgsText(request.scriptArgs ?? {}).replace(/ /g, ',');
  if (scriptArgs) args.push(`--script-args=${scriptArgs}`);
  if (request.traceroute) args.push('--traceroute');
  args.push('-v', '--stats-every', '2s', '--noninteractive', '-oX', '-', ...request.targets);
  return args;
}

/** The form of an earlier request (to scan again with the same options). */
export function formOf(request: ScanRequest): ScanForm {
  return {
    label: request.label ?? '',
    targets: request.targets.join(' '),
    scanType: request.scanType,
    ports: request.portRange ?? '',
    serviceDetection: request.serviceDetection,
    osDetection: request.osDetection,
    timing: request.timing,
    maxParallelism: request.maxParallelism?.toString() ?? '',
    hostTimeoutSecs: request.hostTimeoutSecs?.toString() ?? '',
    excludedHosts: request.excludedHosts.join(' '),
    excludedPorts: request.excludedPorts ?? '',
    scripts: request.scripts,
    scriptArgs: scriptArgsText(request.scriptArgs ?? {}),
    traceroute: request.traceroute,
    authorized: false,
  };
}

/** The error says Nmap lacks rights: offer TCP Connect. */
export function isPrivilegeError(message: string | null): boolean {
  return !!message && /Root-Rechte|Npcap|root privileges/i.test(message);
}

/** Targets the user confirmed before; a new one needs the confirmation again. */
export function allConfirmed(targets: readonly string[], confirmed: readonly string[]): boolean {
  return targets.length > 0 && targets.every((t) => confirmed.includes(t));
}

export const MAX_CONFIRMED_TARGETS = 200;

export function rememberTargets(
  confirmed: readonly string[],
  targets: readonly string[],
): string[] {
  const next = [...targets, ...confirmed.filter((t) => !targets.includes(t))];
  return next.slice(0, MAX_CONFIRMED_TARGETS);
}

// ---- results ----

export const CATEGORY_LABEL: Readonly<Record<ServiceCategory, string>> = {
  web: 'Web',
  ssh: 'SSH',
  database: 'Datenbank',
  ftpMail: 'FTP/Mail',
  sslTls: 'SSL/TLS',
  other: 'Sonstige',
};

const DEVICE_LABEL: Readonly<Record<string, string>> = {
  router: 'Router',
  switch: 'Switch',
  firewall: 'Firewall',
  wap: 'Access Point',
  'general purpose': 'Server/Workstation',
  printer: 'Drucker',
  'storage-misc': 'Speicher (NAS)',
  phone: 'Telefon',
  'media device': 'Mediengerät',
  webcam: 'Kamera',
  specialized: 'Spezialgerät',
  bridge: 'Bridge',
  broadband: 'Breitband-Router',
  'load balancer': 'Load Balancer',
  'power-device': 'Stromversorgung',
  'game console': 'Spielkonsole',
  'remote management': 'Fernwartung',
  'terminal server': 'Terminalserver',
  hub: 'Hub',
  proxy: 'Proxy',
  pbx: 'Telefonanlage',
};

/** Nmap's `osclass type` in words. */
export function deviceTypeLabel(type: string | null): string {
  if (!type) return '–';
  return DEVICE_LABEL[type.toLowerCase()] ?? type;
}

/** `reason` of a host the backend added from the system's ARP table (Rust `ARP_REASON`). */
export const ARP_REASON = 'arp-cache';

/** Nmap's `status reason` in words where it is ours; Nmap's own reasons stay as they are. */
export function reasonText(reason: string | null): string {
  if (!reason) return '–';
  if (reason === ARP_REASON) return 'nur ARP-Tabelle des Systems (keine Antwort auf Nmap)';
  return reason;
}

export function scanStatusText(status: ScanStatus): string {
  return {
    running: 'läuft',
    finished: 'abgeschlossen',
    failed: 'fehlgeschlagen',
    stopped: 'abgebrochen',
  }[status];
}

export function scanStatusKind(status: ScanStatus): StatusKind {
  return ({ running: 'busy', finished: 'online', failed: 'offline', stopped: 'unknown' } as const)[
    status
  ];
}

export function portStateKind(state: string): StatusKind {
  if (state === 'open') return 'online';
  if (state === 'closed') return 'offline';
  if (state.includes('filtered')) return 'warning';
  return 'unknown';
}

export function hostAddress(host: ScanHost): string {
  return host.ip ?? host.ipv6 ?? host.mac ?? '–';
}

function serviceText(port: ScanPort): string {
  const name = port.serviceName ?? '?';
  return `${port.port}/${name}${port.tunnel === 'ssl' ? '+tls' : ''}`;
}

export function openPorts(host: ScanHost): ScanPort[] {
  return host.ports.filter((p) => p.state === 'open');
}

/** A host as the result table shows it: text only. */
export interface HostRow {
  readonly id: number;
  readonly ip: string;
  readonly hostname: string;
  readonly status: string;
  readonly mac: string;
  readonly vendor: string;
  readonly os: string;
  readonly device: string;
  readonly openPorts: number;
  readonly services: string;
  readonly segment: string;
  readonly lastScan: string;
}

export function hostRows(hosts: readonly ScanHost[]): HostRow[] {
  return hosts.map((h) => ({
    id: h.id,
    ip: hostAddress(h),
    hostname: h.hostname ?? '',
    status: h.status === 'up' ? 'online' : h.status,
    mac: h.mac ?? '',
    vendor: h.vendor ?? '',
    os: h.osName ? `${h.osName}${h.osAccuracy !== null ? ` (${h.osAccuracy} %)` : ''}` : '',
    device: h.deviceType ? deviceTypeLabel(h.deviceType) : '',
    openPorts: h.openPortCount,
    services: openPorts(h).map(serviceText).join(', '),
    segment: h.segment ?? '',
    lastScan: h.lastSeen > 0 ? formatDateTime(h.lastSeen) : '',
  }));
}

export interface HostFilter {
  /** `all`, `up` or `down`. */
  readonly status: 'all' | 'up' | 'down';
  /** Hosts with at least one open port of this category. */
  readonly category: ServiceCategory | 'all';
  /** Only hosts with at least one open port. */
  readonly openOnly: boolean;
}

export const DEFAULT_HOST_FILTER: HostFilter = { status: 'all', category: 'all', openOnly: false };

export function filterHosts(hosts: readonly ScanHost[], filter: HostFilter): ScanHost[] {
  return hosts.filter(
    (h) =>
      (filter.status === 'all' || h.status === filter.status) &&
      (!filter.openOnly || h.openPortCount > 0) &&
      (filter.category === 'all' ||
        h.ports.some((p) => p.state === 'open' && p.category === filter.category)),
  );
}

/** Open ports per category over all hosts, for the filter chips. */
export function categoryCounts(hosts: readonly ScanHost[]): Record<ServiceCategory, number> {
  const counts: Record<ServiceCategory, number> = {
    web: 0,
    ssh: 0,
    database: 0,
    ftpMail: 0,
    sslTls: 0,
    other: 0,
  };
  for (const h of hosts) for (const p of h.ports) if (p.state === 'open') counts[p.category]++;
  return counts;
}

/** A port as the detail table shows it. */
export interface PortRow {
  readonly key: string;
  readonly port: string;
  readonly state: string;
  readonly service: string;
  readonly product: string;
  readonly tls: string;
  readonly category: string;
  readonly reason: string;
}

export function portRows(ports: readonly ScanPort[]): PortRow[] {
  return ports.map((p) => ({
    key: `${p.port}/${p.protocol}`,
    port: `${p.port}/${p.protocol}`,
    state: p.state,
    service: p.serviceName ?? '',
    product: [p.product, p.version, p.extraInfo && `(${p.extraInfo})`].filter(Boolean).join(' '),
    tls: p.tunnel === 'ssl' ? 'TLS' : '',
    category: CATEGORY_LABEL[p.category],
    reason: p.reason ?? '',
  }));
}
