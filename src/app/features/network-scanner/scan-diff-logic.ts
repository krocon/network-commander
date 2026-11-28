/** Pure logic of the scan comparison: which scans to compare and the entries to show. */
import { ScanDiff, ScanSummary } from '../../core/models/scanner.models';
import { StatusKind } from '../../shared/status-badge';

export type DiffKind = 'added' | 'removed' | 'changed' | 'moved';

export interface DiffEntry {
  readonly id: string;
  readonly kind: DiffKind;
  /** Never colour alone: `+`, `−`, `~`, `→`. */
  readonly symbol: string;
  readonly badge: StatusKind;
  readonly label: string;
  readonly title: string;
  readonly details: readonly string[];
}

const KIND: Readonly<Record<DiffKind, { symbol: string; badge: StatusKind; label: string }>> = {
  added: { symbol: '+', badge: 'online', label: 'neu' },
  removed: { symbol: '−', badge: 'offline', label: 'nicht mehr erreichbar' },
  changed: { symbol: '~', badge: 'warning', label: 'geändert' },
  moved: { symbol: '→', badge: 'unknown', label: 'neue Adresse' },
};

function port(p: { port: number; protocol: string; service?: string | null }): string {
  return `${p.port}/${p.protocol}${p.service ? ` (${p.service})` : ''}`;
}

function name(key: string, hostname: string | null): string {
  return hostname ? `${key} – ${hostname}` : key;
}

export function diffEntries(diff: ScanDiff): DiffEntry[] {
  const entries: DiffEntry[] = [];
  for (const h of diff.added) {
    entries.push({
      id: `added-${h.key}`,
      kind: 'added',
      ...KIND.added,
      title: name(h.key, h.hostname),
      details: h.openPorts > 0 ? [`${h.openPorts} offene Ports`] : [],
    });
  }
  for (const h of diff.removed) {
    entries.push({
      id: `removed-${h.key}`,
      kind: 'removed',
      ...KIND.removed,
      title: name(h.key, h.hostname),
      details: h.openPorts > 0 ? [`hatte ${h.openPorts} offene Ports`] : [],
    });
  }
  for (const c of diff.changed) {
    const details = [
      ...c.opened.map((p) => `+ Port geöffnet: ${port(p)}`),
      ...c.closed.map((p) => `− Port geschlossen: ${port(p)}`),
      ...c.stateChanges.map((p) => `~ ${p.port}/${p.protocol}: ${p.before} → ${p.after}`),
      ...c.serviceChanges.map((p) => `~ Dienst ${p.port}/${p.protocol}: ${p.before} → ${p.after}`),
      ...(c.osChanged ? [`~ Betriebssystem: ${c.osBefore ?? '–'} → ${c.osAfter ?? '–'}`] : []),
    ];
    entries.push({
      id: `changed-${c.host.key}`,
      kind: 'changed',
      ...KIND.changed,
      title: name(c.host.key, c.host.hostname),
      details,
    });
  }
  for (const m of diff.moved) {
    entries.push({
      id: `moved-${m.mac}`,
      kind: 'moved',
      ...KIND.moved,
      title: `${m.before} → ${m.after}`,
      details: [`gleiche MAC-Adresse ${m.mac}`],
    });
  }
  return entries;
}

export function diffCounts(diff: ScanDiff): Record<DiffKind | 'unchanged', number> {
  return {
    added: diff.added.length,
    removed: diff.removed.length,
    changed: diff.changed.length,
    moved: diff.moved.length,
    unchanged: diff.unchanged,
  };
}

function sameTargets(a: ScanSummary, b: ScanSummary): boolean {
  return JSON.stringify(a.targets) === JSON.stringify(b.targets);
}

/**
 * The scans to compare by default: B is the open scan (or the newest finished), A the scan before it
 * with the same targets, else the finished scan before it. `null` with fewer than two.
 */
export function defaultPair(
  scans: readonly ScanSummary[],
  activeId: number | null,
): [number, number] | null {
  const finished = scans.filter((s) => s.status === 'finished' || s.status === 'stopped');
  const b = finished.find((s) => s.id === activeId) ?? finished[0];
  if (!b) return null;
  const older = finished.filter((s) => s.id !== b.id && s.startedAt <= b.startedAt);
  const a = older.find((s) => sameTargets(s, b)) ?? older[0];
  return a ? [a.id, b.id] : null;
}
