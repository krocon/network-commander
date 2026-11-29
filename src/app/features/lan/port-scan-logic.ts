import { Messages } from '../../core/i18n/messages.de';
import { PortScanSpec, PortScanState } from '../../core/models/models';
import { PORT_TOP_MAX, PortScanSettings } from '../../core/settings/settings.models';

/** Entries of a port list (`1-100` is one entry); src-tauri `portscan.rs` has the same rules. */
export const MAX_LIST_ENTRIES = 200;

/** `80, 443, 1000-1100` → the ports, sorted, each once; or what is wrong, in words. */
export function parsePortList(text: string, m: Messages): number[] | string {
  const entries = text
    .split(/[,; \n]/)
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
  if (entries.length === 0) return m.ports.errNone;
  if (entries.length > MAX_LIST_ENTRIES) return m.ports.errMany(MAX_LIST_ENTRIES);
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
      if (a === null) return m.ports.errPort(entry.slice(0, dash).trim());
      if (b === null) return m.ports.errPort(entry.slice(dash + 1).trim());
      if (a > b) return m.ports.errOrder(entry);
      for (let p = a; p <= b; p++) out.add(p);
    } else {
      const p = port(entry);
      if (p === null) return m.ports.errPort(entry);
      out.add(p);
    }
  }
  return [...out].sort((x, y) => x - y);
}

/** What is wrong with the setting, in words; `null` when it can be scanned. */
export function portScanError(s: PortScanSettings, m: Messages): string | null {
  if (s.kind === 'common') {
    return Number.isInteger(s.top) && s.top >= 1 && s.top <= PORT_TOP_MAX
      ? null
      : m.ports.errTop(PORT_TOP_MAX);
  }
  if (s.kind === 'list') {
    const ports = parsePortList(s.list, m);
    return typeof ports === 'string' ? ports : null;
  }
  return null;
}

/** The setting as the backend takes it. */
export function portScanSpec(s: PortScanSettings, learned: readonly number[]): PortScanSpec {
  switch (s.kind) {
    case 'all':
      return { kind: 'all' };
    case 'list':
      return { kind: 'list', list: s.list };
    default:
      return { kind: 'common', top: s.top, extra: [...learned] };
  }
}

/** How the setting reads in the menu. */
export function portScanSummary(s: PortScanSettings, m: Messages, learned = 0): string {
  switch (s.kind) {
    case 'all':
      return m.ports.summaryAll;
    case 'list':
      return s.list.trim() || '–';
    default:
      return m.ports.summaryTop(s.top) + (learned > 0 ? m.ports.andLearned(learned) : '');
  }
}

/** `412 von 1.000 Ports` */
export function portProgressText(state: PortScanState, m: Messages): string {
  return m.ports.of(state.done.toLocaleString(m.locale), state.total.toLocaleString(m.locale));
}

/** 0 … 1 */
export function portProgress(state: PortScanState): number {
  return state.total > 0 ? Math.min(1, state.done / state.total) : 0;
}
