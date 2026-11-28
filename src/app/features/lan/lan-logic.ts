/** Pure logic of the LAN page: rows of the device table, sorting, search, texts. */

import { DeviceLabel } from '../../core/settings/settings.models';
import { LanDevice, LanPhase, LanScanState } from '../../core/models/models';
import { toCsv } from '../../shared/data-table-logic';

/** One row of the device table: texts as shown, the device behind them. */
export interface DeviceRow {
  /** Stable across scans: the MAC address, else the IPv4 address, else the first IPv6 address. */
  readonly key: string;
  readonly ipv4: string;
  readonly ipv6Local: string;
  readonly ipv6Global: string;
  readonly mac: string;
  /** The name the user gave, else the one of the network. */
  readonly hostname: string;
  /** Round trip in ms; `null`: no answer to ping. */
  readonly ping: number | null;
  readonly vendor: string;
  readonly dnsName: string;
  readonly mdnsName: string;
  /** NetBIOS name and workgroup (what macOS calls SMB name and domain). */
  readonly netbiosName: string;
  readonly netbiosGroup: string;
  /** `22, 80, 443` */
  readonly ports: string;
  /** Router, this computer. */
  readonly role: string;
  readonly comment: string;
  /** When a value of the row changed last (`18:42:07`); the table keeps it. */
  readonly changed: string;
  readonly device: LanDevice;
}

export interface DeviceColumn {
  readonly property: keyof DeviceRow & string;
  readonly label: string;
  /** Pixels; without it the column shares the rest of the width. */
  readonly width?: number;
}

export const DEVICE_COLUMNS: readonly DeviceColumn[] = [
  { property: 'ipv4', label: 'IPv4-Adresse', width: 130 },
  { property: 'ipv6Local', label: 'IPv6 lokal', width: 190 },
  { property: 'ipv6Global', label: 'IPv6 global', width: 190 },
  { property: 'mac', label: 'MAC-Adresse', width: 150 },
  { property: 'hostname', label: 'Hostname', width: 240 },
  { property: 'ping', label: 'Ping', width: 80 },
  { property: 'vendor', label: 'Hersteller', width: 220 },
  { property: 'dnsName', label: 'DNS-Name', width: 200 },
  { property: 'mdnsName', label: 'mDNS-Name', width: 200 },
  { property: 'netbiosName', label: 'SMB-Name', width: 130 },
  { property: 'netbiosGroup', label: 'SMB-Domäne', width: 130 },
  { property: 'ports', label: 'TCP-Ports', width: 160 },
  { property: 'role', label: 'Rolle', width: 110 },
  { property: 'comment', label: 'Kommentar', width: 220 },
  { property: 'changed', label: 'Geändert', width: 90 },
];

/** The key under which names and comments of a device are stored. */
export function deviceKey(device: LanDevice): string {
  return device.mac ?? device.ipv4 ?? device.ipv6Local[0] ?? device.ipv6Global[0] ?? '';
}

/** `fe80::1`, `fe80::1 (+2)` */
function firstOf(list: readonly string[]): string {
  if (list.length === 0) return '';
  return list.length === 1 ? list[0] : `${list[0]} (+${list.length - 1})`;
}

export function roleText(device: LanDevice): string {
  if (device.isSelf) return 'Dieser Rechner';
  if (device.isGateway) return 'Router';
  return '';
}

export function toRow(device: LanDevice, labels: Readonly<Record<string, DeviceLabel>>): DeviceRow {
  const key = deviceKey(device);
  const label = labels[key];
  return {
    key,
    ipv4: device.ipv4 ?? '',
    ipv6Local: firstOf(device.ipv6Local),
    ipv6Global: firstOf(device.ipv6Global),
    mac: device.mac ?? '',
    hostname: label?.name ?? device.hostname ?? '',
    ping: device.pingMs,
    vendor: device.vendor ?? (device.randomMac ? 'Private Adresse' : ''),
    dnsName: device.dnsName ?? '',
    mdnsName: device.mdnsName ?? '',
    netbiosName: device.netbiosName ?? '',
    netbiosGroup: device.netbiosGroup ?? '',
    ports: portsText(device.openPorts),
    role: roleText(device),
    comment: label?.comment ?? '',
    changed: '',
    device,
  };
}

export function toRows(
  devices: readonly LanDevice[],
  labels: Readonly<Record<string, DeviceLabel>>,
): DeviceRow[] {
  return devices.map((d) => toRow(d, labels));
}

/** An IPv4 address as a number for sorting; no address sorts last. */
export function ipValue(ip: string): number {
  const parts = ip.split('.');
  if (parts.length !== 4) return Number.MAX_SAFE_INTEGER;
  return parts.reduce((n, p) => n * 256 + (Number.parseInt(p, 10) || 0), 0);
}

export function compareIp(a: string, b: string): number {
  return ipValue(a) - ipValue(b);
}

/** Pings: fast first, no answer last. */
export function comparePing(a: number | null, b: number | null): number {
  return (a ?? Number.MAX_VALUE) - (b ?? Number.MAX_VALUE);
}

/** Every name and address of a device, also those not in a column. */
function deviceText(d: LanDevice): string {
  return [
    ...d.ipv6Local,
    ...d.ipv6Global,
    d.dnsName,
    d.mdnsName,
    d.netbiosName,
    d.netbiosGroup,
    d.hostname,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Rows that hold every word of `query` (case-insensitive, words in any visible column or any name
 * and address of the device). An empty query keeps all rows.
 */
export function searchRows(
  rows: readonly DeviceRow[],
  columns: readonly DeviceColumn[],
  query: string,
): readonly DeviceRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  const textColumns = columns.filter((c) => c.property !== 'ping' && c.property !== 'device');
  return rows.filter((row) => {
    const text = [...textColumns.map((c) => String(row[c.property] ?? '')), deviceText(row.device)]
      .join('\u0000')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The time of a change as the table shows it: `18:42:07`. */
export function timeText(ms: number): string {
  return new Date(ms).toLocaleTimeString('de-DE', { hour12: false });
}

/** `22, 80, 443`; nothing when not checked or none open. */
export function portsText(ports: readonly number[] | null): string {
  return ports ? ports.join(', ') : '';
}

/** The ping cell: `12 ms`, `< 1 ms`, nothing without an answer. */
export function pingText(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1) return '< 1 ms';
  return `${Math.round(ms)} ms`;
}

export function isRunning(phase: LanPhase): boolean {
  return phase === 'discovering' || phase === 'resolving';
}

/** The headline: what is scanned. */
export function scanTitle(state: LanScanState): string {
  const net = state.network;
  if (!net) return 'Noch kein Scan';
  return `Scan von ${net.first} bis ${net.last}`;
}

/** What the scan is doing, for the status line. */
export function phaseText(state: LanScanState): string {
  switch (state.phase) {
    case 'idle':
      return 'Bereit';
    case 'discovering':
      return 'Suche Geräte …';
    case 'resolving':
      return 'Frage Namen ab …';
    case 'stopped':
      return 'Angehalten';
    case 'failed':
      return state.error ?? 'Fehlgeschlagen';
    case 'done': {
      const took =
        state.startedAt !== null && state.finishedAt !== null
          ? ` in ${((state.finishedAt - state.startedAt) / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s`
          : '';
      return `Fertig${took}`;
    }
  }
}

export function countText(shown: number, total: number): string {
  return shown === total ? `Geräte: ${total}` : `Geräte: ${shown} von ${total}`;
}

/** The visible rows as CSV, with every IPv6 address (not only the first). */
export function devicesCsv(rows: readonly DeviceRow[], columns: readonly DeviceColumn[]): string {
  const full = rows.map((row) => ({
    ...row,
    ipv6Local: row.device.ipv6Local.join(' '),
    ipv6Global: row.device.ipv6Global.join(' '),
    ping: row.ping === null ? '' : String(row.ping),
  }));
  return toCsv(full, columns);
}
