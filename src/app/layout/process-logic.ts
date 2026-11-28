import { OutputLine, ProcessInfo, ProcessState } from '../core/models/models';
import { formatDuration, formatTime } from '../shared/format';
import { StatusKind } from '../shared/status-badge';

/** A process as the table shows it: text only. */
export interface ProcessRow {
  readonly id: number;
  readonly label: string;
  readonly tool: string;
  readonly state: string;
  readonly started: string;
  readonly duration: string;
  readonly pid: string;
}

const STATE_TEXT: Readonly<Record<ProcessState, string>> = {
  running: 'läuft',
  exited: 'beendet',
  stopped: 'gestoppt',
  failed: 'fehlgeschlagen',
};

export function stateText(info: ProcessInfo): string {
  if (info.state === 'exited') return `beendet (Code ${info.exitCode ?? '?'})`;
  const percent = info.progress?.percent;
  if (info.state === 'running' && percent !== null && percent !== undefined) {
    return `läuft (${Math.round(percent)} %)`;
  }
  return STATE_TEXT[info.state];
}

export function stateKind(info: ProcessInfo): StatusKind {
  switch (info.state) {
    case 'running':
      return 'busy';
    case 'exited':
      return info.exitCode === 0 ? 'online' : 'warning';
    case 'stopped':
      return 'unknown';
    default:
      return 'offline';
  }
}

/** Rows of the process table. A process that still runs has no duration yet. */
export function processRows(processes: readonly ProcessInfo[]): ProcessRow[] {
  return processes.map((p) => ({
    id: p.id,
    label: p.label,
    tool: p.tool,
    state: stateText(p),
    started: formatTime(p.startedAt),
    duration: p.endedAt === null ? '–' : formatDuration(p.endedAt - p.startedAt),
    pid: p.pid === null ? '–' : String(p.pid),
  }));
}

/** The kept output as one text; lines of stderr are marked, dropped lines are named on top. */
export function outputText(lines: readonly OutputLine[], dropped: number): string {
  const head = dropped > 0 ? [`… ${dropped} ältere Zeilen werden nicht mehr gehalten …`] : [];
  return [
    ...head,
    ...lines.map((l) => (l.stream === 'stderr' ? `[stderr] ${l.text}` : l.text)),
  ].join('\n');
}
