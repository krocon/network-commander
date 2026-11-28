/** Pure logic of alerts and problems: severities, order, filters, the acknowledge check. */
import { ZabbixProblem } from '../../core/models/zabbix.models';
import { formatDateTime, formatDuration } from '../../shared/format';
import { StatusKind } from '../../shared/status-badge';

export const SEVERITIES: readonly { level: number; label: string; symbol: string }[] = [
  { level: 0, label: 'Nicht klassifiziert', symbol: '·' },
  { level: 1, label: 'Information', symbol: 'i' },
  { level: 2, label: 'Warnung', symbol: '!' },
  { level: 3, label: 'Durchschnitt', symbol: '!!' },
  { level: 4, label: 'Hoch', symbol: '▲' },
  { level: 5, label: 'Katastrophe', symbol: '⛔' },
];

export function severityLabel(level: number): string {
  return SEVERITIES[level]?.label ?? String(level);
}

export function severityKind(level: number): StatusKind {
  if (level >= 4) return 'offline';
  if (level >= 2) return 'warning';
  return 'unknown';
}

export function isCritical(p: ZabbixProblem): boolean {
  return p.severity >= 4;
}

/** Most severe first, then newest. */
export function sortProblems(list: readonly ZabbixProblem[]): ZabbixProblem[] {
  return [...list].sort((a, b) => b.severity - a.severity || b.clock - a.clock);
}

export interface ProblemView {
  readonly minSeverity: number;
  readonly unacknowledgedOnly: boolean;
  readonly text: string;
}

export function filterProblems(list: readonly ZabbixProblem[], v: ProblemView): ZabbixProblem[] {
  const words = v.text.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(
    (p) =>
      p.severity >= v.minSeverity &&
      (!v.unacknowledgedOnly || !p.acknowledged) &&
      words.every((w) => `${p.name} ${p.hostName ?? ''}`.toLowerCase().includes(w)),
  );
}

export interface ProblemRow {
  readonly eventId: string;
  readonly severity: string;
  readonly host: string;
  readonly name: string;
  readonly since: string;
  readonly duration: string;
  readonly ack: string;
  readonly alerts: string;
}

export function problemRows(list: readonly ZabbixProblem[], now: number): ProblemRow[] {
  return list.map((p) => ({
    eventId: p.eventId,
    severity: `${SEVERITIES[p.severity]?.symbol ?? ''} ${severityLabel(p.severity)}`.trim(),
    host: p.hostName ?? '',
    name: p.name,
    since: formatDateTime(p.clock),
    duration: formatDuration((p.rClock ?? now) - p.clock),
    ack: p.acknowledged ? `quittiert (${p.acknowledges.length})` : 'offen',
    alerts: p.alerts.length
      ? `${p.alerts.filter((a) => a.status === 'sent').length} gesendet, ${p.alerts.filter((a) => a.status === 'failed').length} fehlgeschlagen`
      : '–',
  }));
}

/** What keeps an acknowledgement from being sent; `null` = fine. */
export function ackError(
  message: string,
  close: boolean,
  problems: readonly ZabbixProblem[],
): string | null {
  if (problems.length === 0) return 'Kein Problem gewählt';
  if (message.length > 2048) return 'Kommentar höchstens 2048 Zeichen';
  if (close && problems.some((p) => !p.manualClose)) {
    return 'Mindestens ein Trigger erlaubt kein manuelles Schließen';
  }
  return null;
}
