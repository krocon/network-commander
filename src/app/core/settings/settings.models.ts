import { DEFAULT_SELECTION, ThemeSelection, sanitizeSelection } from '../theme/theme.models';

/** What the app remembers between starts. Stored as one JSON document in SQLite (`settings`). */
export interface Settings {
  readonly themeSelection: ThemeSelection;
  /** The sidebar shows icons only. */
  readonly sidebarCollapsed: boolean;
  /** The panel of the running processes at the bottom. */
  readonly processPanelOpen: boolean;
  readonly processPanelHeight: number;
}

export const PROCESS_PANEL_MIN = 140;
export const PROCESS_PANEL_MAX = 640;

export const DEFAULT_SETTINGS: Settings = {
  themeSelection: DEFAULT_SELECTION,
  sidebarCollapsed: false,
  processPanelOpen: false,
  processPanelHeight: 260,
};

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
  };
}
