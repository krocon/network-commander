import { DEFAULT_SELECTION, ThemeSelection, sanitizeSelection } from '../theme/theme.models';

/** What the app remembers between starts. Stored as one JSON document in SQLite (`settings`). */
export interface Settings {
  readonly themeSelection: ThemeSelection;
  /** The sidebar shows icons only. */
  readonly sidebarCollapsed: boolean;
  /** The panel of the running processes at the bottom. */
  readonly processPanelOpen: boolean;
  readonly processPanelHeight: number;
  /** Scan targets the user confirmed as authorized (newest first); a new one asks again. */
  readonly scannerConfirmedTargets: readonly string[];
  /** Display filters used last in the Packet Analyzer (newest first). */
  readonly captureFilterHistory: readonly string[];
  /** Columns hidden in the packet table. */
  readonly packetColumnsHidden: readonly string[] | null;
  /** The project scans, tests and captures belong to (prompt 011). */
  readonly activeProjectId: number;
  /** Dashboard widgets in order; `null` = the default layout. */
  readonly dashboardLayout: readonly WidgetPlacement[] | null;
}

/** A widget on the dashboard: its catalog id and its width in columns. */
export interface WidgetPlacement {
  readonly id: string;
  readonly size: 1 | 2;
}

/** Placements with a plausible id, each id once; unknown ids are sorted out by the dashboard. */
export function placementList(value: unknown): WidgetPlacement[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const out: WidgetPlacement[] = [];
  for (const v of value.slice(0, 100)) {
    if (!v || typeof v !== 'object') continue;
    const { id, size } = v as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, size: size === 2 ? 2 : 1 });
  }
  return out;
}

export const PROCESS_PANEL_MIN = 140;
export const PROCESS_PANEL_MAX = 640;

export const DEFAULT_SETTINGS: Settings = {
  themeSelection: DEFAULT_SELECTION,
  sidebarCollapsed: false,
  processPanelOpen: false,
  processPanelHeight: 260,
  scannerConfirmedTargets: [],
  captureFilterHistory: [],
  packetColumnsHidden: null,
  activeProjectId: 1,
  dashboardLayout: null,
};

/** A list of strings, at most `max`, each at most 255 characters; anything else is dropped. */
export function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255)
    .slice(0, max);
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
  const height = s['processPanelHeight'];
  return {
    themeSelection: sanitizeSelection(s['themeSelection']),
    sidebarCollapsed: bool(s['sidebarCollapsed'], DEFAULT_SETTINGS.sidebarCollapsed),
    processPanelOpen: bool(s['processPanelOpen'], DEFAULT_SETTINGS.processPanelOpen),
    processPanelHeight:
      typeof height === 'number' && Number.isFinite(height)
        ? Math.min(PROCESS_PANEL_MAX, Math.max(PROCESS_PANEL_MIN, Math.round(height)))
        : DEFAULT_SETTINGS.processPanelHeight,
    scannerConfirmedTargets: stringList(s['scannerConfirmedTargets'], 200),
    captureFilterHistory: stringList(s['captureFilterHistory'], 20),
    packetColumnsHidden: Array.isArray(s['packetColumnsHidden'])
      ? stringList(s['packetColumnsHidden'], 20)
      : null,
    activeProjectId:
      typeof s['activeProjectId'] === 'number' &&
      Number.isInteger(s['activeProjectId']) &&
      s['activeProjectId'] > 0
        ? s['activeProjectId']
        : DEFAULT_SETTINGS.activeProjectId,
    dashboardLayout: placementList(s['dashboardLayout']),
  };
}
