import { LanRange } from '../models/models';
import { DEFAULT_SELECTION, ThemeSelection, sanitizeSelection } from '../theme/theme.models';

/** What the user wrote about a device (key: its MAC address, else its IPv4 address). */
export interface DeviceLabel {
  /** Shown instead of the name the network gave. */
  readonly name?: string;
  readonly comment?: string;
}

/** What the app remembers between starts. Stored as one JSON document (`settings.json`). */
export interface Settings {
  readonly themeSelection: ThemeSelection;
  /** The detail panel on the right. */
  readonly detailsOpen: boolean;
  readonly detailsWidth: number;
  /** Scan as soon as the app starts. */
  readonly scanOnStart: boolean;
  /** The interface to scan; `null` = the one of the default route. */
  readonly scanInterface: string | null;
  /** The part of the network to scan; `null` = all of it (at most the /24 around this computer). */
  readonly scanRange: LanRange | null;
  /** Ranges kept for later (setup dialog). */
  readonly savedRanges: readonly LanRange[];
  /** Check the common TCP ports of every device. */
  readonly scanPorts: boolean;
  /** `live`: scan again and again, the list stays and is updated. */
  readonly scanMode: ScanMode;
  /** What the port scan of one device covers (dialog „Port-Scan einrichten“). */
  readonly portScan: PortScanSettings;
  /** Columns hidden in the device table. */
  readonly hiddenColumns: readonly string[];
  readonly deviceLabels: Readonly<Record<string, DeviceLabel>>;
}

export type ScanMode = 'once' | 'live';

/** The port scan choice; `top` and `list` are kept while another kind is chosen. */
export interface PortScanSettings {
  readonly kind: 'common' | 'all' | 'list';
  /** How many of the ports Nmap finds open most often. */
  readonly top: number;
  /** `80, 443, 1000-1100` */
  readonly list: string;
}

/** Ports in the Nmap ranking (src-tauri `TOP_TCP_PORTS`). */
export const PORT_TOP_MAX = 4259;
const PORT_LIST_MAX = 2000;

export const DEFAULT_PORT_SCAN: PortScanSettings = {
  kind: 'common',
  top: 1000,
  list: '80, 443, 1000-1100',
};

export function cleanPortScan(value: unknown): PortScanSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_PORT_SCAN;
  const { kind, top, list } = value as Record<string, unknown>;
  return {
    kind: kind === 'all' || kind === 'list' ? kind : 'common',
    top:
      typeof top === 'number' && Number.isFinite(top)
        ? Math.min(PORT_TOP_MAX, Math.max(1, Math.round(top)))
        : DEFAULT_PORT_SCAN.top,
    list: typeof list === 'string' ? list.slice(0, PORT_LIST_MAX) : DEFAULT_PORT_SCAN.list,
  };
}

export const DETAILS_MIN = 260;
export const DETAILS_MAX = 640;
export const NAME_MAX = 100;
export const COMMENT_MAX = 1000;
const LABELS_MAX = 5000;

export const DEFAULT_SETTINGS: Settings = {
  themeSelection: DEFAULT_SELECTION,
  detailsOpen: true,
  detailsWidth: 360,
  scanOnStart: true,
  scanInterface: null,
  scanRange: null,
  savedRanges: [],
  scanPorts: true,
  scanMode: 'once',
  portScan: DEFAULT_PORT_SCAN,
  // the role is in the details
  hiddenColumns: ['role'],
  deviceLabels: {},
};

/** A list of strings, at most `max`, each at most 255 characters; anything else is dropped. */
export function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255)
    .slice(0, max);
}

/** Trimmed text of at most `max` characters; `undefined` for anything else or nothing. */
function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed.length > 0 ? trimmed : undefined;
}

/** A label with its fields cleaned; `null` when nothing is left. */
export function cleanLabel(value: unknown): DeviceLabel | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const name = text(v['name'], NAME_MAX);
  const comment = text(v['comment'], COMMENT_MAX);
  if (!name && !comment) return null;
  return { ...(name ? { name } : {}), ...(comment ? { comment } : {}) };
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** Two IPv4 addresses; `null` for anything else (the backend checks the rest). */
export function cleanRange(value: unknown): LanRange | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { first, last } = value as Record<string, unknown>;
  if (typeof first !== 'string' || typeof last !== 'string') return null;
  return IPV4.test(first) && IPV4.test(last) ? { first, last } : null;
}

export function rangeList(value: unknown): LanRange[] {
  if (!Array.isArray(value)) return [];
  const out: LanRange[] = [];
  for (const v of value.slice(0, 50)) {
    const range = cleanRange(v);
    if (range && !out.some((r) => r.first === range.first && r.last === range.last))
      out.push(range);
  }
  return out;
}

export function labelMap(value: unknown): Record<string, DeviceLabel> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, DeviceLabel> = {};
  for (const [key, raw] of Object.entries(value).slice(0, LABELS_MAX)) {
    if (key.length === 0 || key.length > 64) continue;
    const label = cleanLabel(raw);
    if (label) out[key] = label;
  }
  return out;
}

/**
 * Stored settings, forgiving: what is missing or broken gets its default, so files of older and
 * newer versions keep loading. Unknown keys are dropped.
 */
export function mergeSettings(saved: unknown): Settings {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return DEFAULT_SETTINGS;
  const s = saved as Record<string, unknown>;
  const bool = (value: unknown, fallback: boolean) =>
    typeof value === 'boolean' ? value : fallback;
  const width = s['detailsWidth'];
  const iface = s['scanInterface'];
  return {
    themeSelection: sanitizeSelection(s['themeSelection']),
    detailsOpen: bool(s['detailsOpen'], DEFAULT_SETTINGS.detailsOpen),
    detailsWidth:
      typeof width === 'number' && Number.isFinite(width)
        ? Math.min(DETAILS_MAX, Math.max(DETAILS_MIN, Math.round(width)))
        : DEFAULT_SETTINGS.detailsWidth,
    scanOnStart: bool(s['scanOnStart'], DEFAULT_SETTINGS.scanOnStart),
    scanInterface: typeof iface === 'string' && /^[\w.:-]{1,32}$/.test(iface) ? iface : null,
    scanRange: cleanRange(s['scanRange']),
    savedRanges: rangeList(s['savedRanges']),
    scanPorts: bool(s['scanPorts'], DEFAULT_SETTINGS.scanPorts),
    scanMode: s['scanMode'] === 'live' ? 'live' : 'once',
    portScan: cleanPortScan(s['portScan']),
    hiddenColumns: Array.isArray(s['hiddenColumns'])
      ? stringList(s['hiddenColumns'], 30)
      : DEFAULT_SETTINGS.hiddenColumns,
    deviceLabels: labelMap(s['deviceLabels']),
  };
}
