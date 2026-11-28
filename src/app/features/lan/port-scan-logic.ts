import { PortScanSpec, PortScanState } from '../../core/models/models';
import { PORT_TOP_MAX, PortScanSettings } from '../../core/settings/settings.models';

/** Entries of a port list (`1-100` is one entry); src-tauri `portscan.rs` has the same rules. */
export const MAX_LIST_ENTRIES = 200;

/** `80, 443, 1000-1100` → the ports, sorted, each once; or what is wrong, in words. */
export function parsePortList(text: string): number[] | string {
  const entries = text
    .split(/[,; \n]/)
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  if (entries.length === 0) return 'keine Ports angegeben';
  if (entries.length > MAX_LIST_ENTRIES) return `höchstens ${MAX_LIST_ENTRIES} Einträge`;
  const port = (v: string): number | null => {
    const t = v.trim();
    if (!/^\d{1,5}$/.test(t)) return null;
    const n = Number(t);
    return n >= 1 && n <= 65535 ? n : null;
  };
  const out = new Set<number>();
  for (const entry of entries) {
    const dash = entry.indexOf('-');
    if (dash >= 0) {
      const a = port(entry.slice(0, dash));
      const b = port(entry.slice(dash + 1));
      if (a === null) return `„${entry.slice(0, dash).trim()}“ ist kein Port (1–65535)`;
      if (b === null) return `„${entry.slice(dash + 1).trim()}“ ist kein Port (1–65535)`;
      if (a > b) return `„${entry}“: Anfang nach Ende`;
      for (let p = a; p <= b; p++) out.add(p);
    } else {
      const p = port(entry);
      if (p === null) return `„${entry}“ ist kein Port (1–65535)`;
      out.add(p);
    }
  }
  return [...out].sort((x, y) => x - y);
}

/** What is wrong with the setting, in words; `null` when it can be scanned. */
export function portScanError(s: PortScanSettings): string | null {
  if (s.kind === 'common') {
    return Number.isInteger(s.top) && s.top >= 1 && s.top <= PORT_TOP_MAX
      ? null
      : `1 bis ${PORT_TOP_MAX} Ports`;
  }
  if (s.kind === 'list') {
    const ports = parsePortList(s.list);
    return typeof ports === 'string' ? ports : null;
  }
  return null;
}

/** The setting as the backend takes it. */
export function portScanSpec(s: PortScanSettings): PortScanSpec {
  switch (s.kind) {
    case 'all':
      return { kind: 'all' };
    case 'list':
      return { kind: 'list', list: s.list };
    default:
      return { kind: 'common', top: s.top };
  }
}

/** How the setting reads in the menu. */
export function portScanSummary(s: PortScanSettings): string {
  switch (s.kind) {
    case 'all':
      return 'alle 65535 Ports';
    case 'list':
      return s.list.trim() || '–';
    default:
      return s.top === 1 ? 'der häufigste Port' : `die ${s.top} häufigsten Ports`;
  }
}

/** `412 von 1000 Ports` */
export function portProgressText(state: PortScanState): string {
  return `${state.done.toLocaleString('de-DE')} von ${state.total.toLocaleString('de-DE')} Ports`;
}

/** 0 … 1 */
export function portProgress(state: PortScanState): number {
  return state.total > 0 ? Math.min(1, state.done / state.total) : 0;
}
