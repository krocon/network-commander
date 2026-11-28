import { WidgetPlacement } from '../../core/settings/settings.models';

export type WidgetGroup = 'KPI' | 'Diagramm' | 'Übersicht';

export interface WidgetDef {
  readonly id: string;
  readonly label: string;
  readonly group: WidgetGroup;
  readonly size: 1 | 2;
}

/** All widgets with stable ids (they are stored in the settings). */
export const WIDGETS: readonly WidgetDef[] = [
  { id: 'kpi-devices', label: 'Total Devices', group: 'KPI', size: 1 },
  { id: 'kpi-online', label: 'Online Devices', group: 'KPI', size: 1 },
  { id: 'kpi-offline', label: 'Offline Devices', group: 'KPI', size: 1 },
  { id: 'kpi-ports', label: 'Open Ports', group: 'KPI', size: 1 },
  { id: 'kpi-alerts', label: 'Active Alerts', group: 'KPI', size: 1 },
  { id: 'kpi-bandwidth', label: 'Current Bandwidth', group: 'KPI', size: 1 },
  { id: 'kpi-latency', label: 'Average Latency', group: 'KPI', size: 1 },
  { id: 'kpi-last-scan', label: 'Last Scan', group: 'KPI', size: 1 },
  { id: 'chart-traffic', label: 'Network Traffic', group: 'Diagramm', size: 2 },
  { id: 'chart-bandwidth', label: 'Bandwidth History', group: 'Diagramm', size: 2 },
  { id: 'chart-availability', label: 'Device Availability', group: 'Diagramm', size: 2 },
  { id: 'chart-protocols', label: 'Protocol Distribution', group: 'Diagramm', size: 2 },
  { id: 'chart-ports', label: 'Open Ports Distribution', group: 'Diagramm', size: 2 },
  { id: 'chart-health', label: 'Network Health', group: 'Diagramm', size: 2 },
  { id: 'chart-performance', label: 'Performance History', group: 'Diagramm', size: 2 },
  { id: 'quick-actions', label: 'Quick Actions', group: 'Übersicht', size: 1 },
  { id: 'recent', label: 'Zuletzt verwendete Analysen', group: 'Übersicht', size: 1 },
  { id: 'feed', label: 'Activity Feed', group: 'Übersicht', size: 2 },
  { id: 'tools', label: 'Werkzeuge', group: 'Übersicht', size: 2 },
  { id: 'processes', label: 'Prozesse', group: 'Übersicht', size: 2 },
];

const BY_ID = new Map(WIDGETS.map((w) => [w.id, w]));

export function widget(id: string): WidgetDef | null {
  return BY_ID.get(id) ?? null;
}

export const DEFAULT_LAYOUT: readonly WidgetPlacement[] = [
  ...WIDGETS.filter((w) => w.group === 'KPI'),
  ...['quick-actions', 'recent', 'feed'].map((id) => BY_ID.get(id) as WidgetDef),
  ...WIDGETS.filter((w) => w.group === 'Diagramm'),
  ...['tools', 'processes'].map((id) => BY_ID.get(id) as WidgetDef),
].map((w) => ({ id: w.id, size: w.size }));

/** The stored layout without ids this version does not know; `null` gives the default. */
export function resolveLayout(saved: readonly WidgetPlacement[] | null): WidgetPlacement[] {
  if (saved === null) return [...DEFAULT_LAYOUT];
  return saved.filter((p) => BY_ID.has(p.id));
}

export function availableWidgets(layout: readonly WidgetPlacement[]): WidgetDef[] {
  const used = new Set(layout.map((p) => p.id));
  return WIDGETS.filter((w) => !used.has(w.id));
}

export function addWidget(layout: readonly WidgetPlacement[], id: string): WidgetPlacement[] {
  const def = BY_ID.get(id);
  if (!def || layout.some((p) => p.id === id)) return [...layout];
  return [...layout, { id, size: def.size }];
}

export function removeWidget(layout: readonly WidgetPlacement[], id: string): WidgetPlacement[] {
  return layout.filter((p) => p.id !== id);
}

/** One place up (`-1`) or down (`+1`); at the ends nothing happens. */
export function moveWidget(
  layout: readonly WidgetPlacement[],
  id: string,
  step: -1 | 1,
): WidgetPlacement[] {
  const i = layout.findIndex((p) => p.id === id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= layout.length) return [...layout];
  const out = [...layout];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Drag and drop: `id` takes the place of `target` (the others move one on). */
export function moveBefore(
  layout: readonly WidgetPlacement[],
  id: string,
  target: string,
): WidgetPlacement[] {
  if (id === target) return [...layout];
  const moving = layout.find((p) => p.id === id);
  const from = layout.findIndex((p) => p.id === id);
  const to = layout.findIndex((p) => p.id === target);
  if (!moving || to < 0) return [...layout];
  const out = layout.filter((p) => p.id !== id);
  // dropping on a later widget puts it after that one, an earlier one before it
  const at = out.findIndex((p) => p.id === target) + (from < to ? 1 : 0);
  out.splice(at, 0, moving);
  return out;
}

export function toggleSize(layout: readonly WidgetPlacement[], id: string): WidgetPlacement[] {
  return layout.map((p) => (p.id === id ? { ...p, size: p.size === 1 ? 2 : 1 } : p));
}

/** Same as the default (then `null` is stored, so new widgets of later versions appear). */
export function isDefault(layout: readonly WidgetPlacement[]): boolean {
  return (
    layout.length === DEFAULT_LAYOUT.length &&
    layout.every((p, i) => p.id === DEFAULT_LAYOUT[i].id && p.size === DEFAULT_LAYOUT[i].size)
  );
}
