/** Pure logic of Network Monitoring: servers, hosts, filters and how figures are written. */
import { ZabbixHost, ZabbixMetric, ZabbixServer } from '../../core/models/zabbix.models';
import { formatBitrate, formatMs, formatPercent } from '../../shared/format';
import { StatusKind } from '../../shared/status-badge';

export const DEVICE_LABEL: Readonly<Record<string, string>> = {
  router: 'Router',
  switch: 'Switch',
  firewall: 'Firewall',
  accessPoint: 'WLAN Access Point',
  server: 'Server',
  networkDevice: 'Netzwerkgerät',
};

export function deviceLabel(type: string): string {
  return DEVICE_LABEL[type] ?? type;
}

export function serverStatusKind(status: string): StatusKind {
  return (
    ({ online: 'online', offline: 'offline', warning: 'warning' } as Record<string, StatusKind>)[
      status
    ] ?? 'unknown'
  );
}

export function serverStatusText(server: ZabbixServer): string {
  const text = {
    online: 'verbunden',
    offline: 'nicht erreichbar',
    warning: 'verbunden (unsicher)',
  }[server.lastStatus];
  return text ?? (server.enabled ? 'nicht geprüft' : 'ausgeschaltet');
}

export function availabilityKind(a: string): StatusKind {
  return a === 'available' ? 'online' : a === 'unavailable' ? 'offline' : 'unknown';
}

export function availabilityText(a: string): string {
  return a === 'available' ? 'verfügbar' : a === 'unavailable' ? 'nicht verfügbar' : 'unbekannt';
}

/** The endpoint the backend will use for a typed URL (preview), or `null` when it is no URL. */
export function endpointPreview(url: string): string | null {
  const t = url.trim();
  if (!/^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/i.test(t)) return null;
  const base = t.replace(/\/+$/, '').replace(/\/api_jsonrpc\.php$/i, '');
  return `${base}/api_jsonrpc.php`;
}

export interface ServerForm {
  readonly id: number | null;
  readonly name: string;
  readonly url: string;
  readonly authMode: 'token' | 'credentials';
  readonly username: string;
  readonly secret: string;
  readonly allowInsecureTls: boolean;
  readonly enabled: boolean;
}

export const EMPTY_SERVER_FORM: ServerForm = {
  id: null,
  name: '',
  url: '',
  authMode: 'token',
  username: '',
  secret: '',
  allowInsecureTls: false,
  enabled: true,
};

export function checkServerForm(form: ServerForm, hasSecret: boolean): string[] {
  const errors: string[] = [];
  if (!form.name.trim()) errors.push('Name angeben');
  if (!endpointPreview(form.url))
    errors.push('URL mit http:// oder https:// angeben, ohne Zugangsdaten');
  if (form.authMode === 'credentials' && !form.username.trim()) errors.push('Benutzername angeben');
  if (!form.secret && !hasSecret)
    errors.push(form.authMode === 'token' ? 'API-Token angeben' : 'Passwort angeben');
  return errors;
}

/** Warnings that stay on screen while true. */
export function securityNotes(form: Pick<ServerForm, 'url' | 'allowInsecureTls'>): string[] {
  const notes: string[] = [];
  if (/^http:\/\//i.test(form.url.trim())) {
    notes.push('http:// überträgt Token bzw. Passwort unverschlüsselt.');
  }
  if (form.allowInsecureTls) {
    notes.push(
      'Die Zertifikatsprüfung ist für diesen Server aus: nur in einem Labornetz verwenden.',
    );
  }
  return notes;
}

export interface HostFilter {
  readonly deviceType: string;
  readonly group: string;
  readonly segment: string;
  readonly availability: string;
}

export const ALL_HOSTS: HostFilter = { deviceType: '', group: '', segment: '', availability: '' };

export function filterHosts(hosts: readonly ZabbixHost[], f: HostFilter): ZabbixHost[] {
  return hosts.filter(
    (h) =>
      (!f.deviceType || h.deviceType === f.deviceType) &&
      (!f.group || h.groups.includes(f.group)) &&
      (!f.segment || h.segment === f.segment) &&
      (!f.availability || h.available === f.availability),
  );
}

export function distinct(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b));
}

/** `SNMP v3 (authPriv)`, `SNMP v2c`, `Agent`. */
export function snmpBadge(host: ZabbixHost): string {
  const snmp = host.interfaces.find((i) => i.snmp)?.snmp;
  if (!snmp) return host.interfaces.some((i) => i.kind === 'agent') ? 'Agent' : '–';
  return snmp.version === 'v3' && snmp.securityLevel
    ? `SNMP v3 (${snmp.securityLevel})`
    : `SNMP ${snmp.version}`;
}

export interface HostRow {
  readonly hostId: string;
  readonly name: string;
  readonly status: string;
  readonly ip: string;
  readonly type: string;
  readonly snmp: string;
  readonly groups: string;
  readonly templates: string;
  readonly segment: string;
}

export function hostRows(hosts: readonly ZabbixHost[]): HostRow[] {
  return hosts.map((h) => ({
    hostId: h.hostId,
    name: h.name,
    status: `${availabilityText(h.available)}${h.monitored ? '' : ' · deaktiviert'}`,
    ip: h.ip ?? h.dns ?? '',
    type: deviceLabel(h.deviceType),
    snmp: snmpBadge(h),
    groups: h.groups.join(', '),
    templates: h.templates.join(', '),
    segment: h.segment ?? '',
  }));
}

/** `3 d 4 h`, `5 h 12 min`, `42 min`. */
export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

export function formatMetric(m: Pick<ZabbixMetric, 'value' | 'unit'>): string {
  if (m.value === null) return '–';
  switch (m.unit) {
    case '%':
      return formatPercent(m.value);
    case 'bps':
      return formatBitrate(m.value);
    case 'ms':
      return formatMs(m.value);
    case 's':
      return formatUptime(m.value);
    case '°C':
      return `${m.value.toFixed(1).replace('.', ',')} °C`;
    default:
      return String(Math.round(m.value * 100) / 100);
  }
}
