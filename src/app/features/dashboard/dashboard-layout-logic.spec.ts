import {
  DEFAULT_LAYOUT,
  WIDGETS,
  addWidget,
  availableWidgets,
  isDefault,
  moveBefore,
  moveWidget,
  removeWidget,
  resolveLayout,
  toggleSize,
  widget,
} from './dashboard-layout-logic';

const ids = (l: { id: string }[]) => l.map((p) => p.id);

describe('dashboard-layout-logic', () => {
  it('has all 8 KPIs, 7 charts and the overview widgets in the default', () => {
    expect(WIDGETS.filter((w) => w.group === 'KPI').length).toBe(8);
    expect(WIDGETS.filter((w) => w.group === 'Diagramm').length).toBe(7);
    expect(DEFAULT_LAYOUT.length).toBe(WIDGETS.length);
    expect(new Set(ids([...DEFAULT_LAYOUT])).size).toBe(WIDGETS.length);
    expect(resolveLayout(null)).toEqual(DEFAULT_LAYOUT);
    expect(isDefault(resolveLayout(null))).toBe(true);
    expect(widget('feed')?.label).toBe('Activity Feed');
    expect(widget('nope')).toBeNull();
  });

  it('drops widget ids it does not know (older or newer versions)', () => {
    const l = resolveLayout([
      { id: 'kpi-online', size: 2 },
      { id: 'chart-gone', size: 1 },
    ]);
    expect(l).toEqual([{ id: 'kpi-online', size: 2 }]);
    expect(availableWidgets(l).length).toBe(WIDGETS.length - 1);
  });

  it('adds once, removes, moves and resizes', () => {
    let l = resolveLayout([{ id: 'feed', size: 2 }]);
    l = addWidget(l, 'kpi-alerts');
    l = addWidget(l, 'kpi-alerts');
    l = addWidget(l, 'unknown');
    expect(l).toEqual([
      { id: 'feed', size: 2 },
      { id: 'kpi-alerts', size: 1 },
    ]);
    expect(ids(moveWidget(l, 'kpi-alerts', -1))).toEqual(['kpi-alerts', 'feed']);
    expect(ids(moveWidget(l, 'feed', -1))).toEqual(['feed', 'kpi-alerts']);
    expect(ids(moveWidget(l, 'kpi-alerts', 1))).toEqual(['feed', 'kpi-alerts']);
    expect(toggleSize(l, 'feed')[0].size).toBe(1);
    expect(toggleSize(toggleSize(l, 'feed'), 'feed')[0].size).toBe(2);
    expect(removeWidget(l, 'feed')).toEqual([{ id: 'kpi-alerts', size: 1 }]);
    expect(isDefault(l)).toBe(false);
  });

  it('drops a dragged widget on the place of another', () => {
    const l = resolveLayout([
      { id: 'a-1', size: 1 },
      { id: 'kpi-online', size: 1 },
      { id: 'kpi-offline', size: 1 },
      { id: 'kpi-ports', size: 1 },
    ]).concat();
    const base = [
      { id: 'kpi-devices', size: 1 as const },
      { id: 'kpi-online', size: 1 as const },
      { id: 'kpi-offline', size: 1 as const },
      { id: 'kpi-ports', size: 1 as const },
    ];
    expect(l.length).toBe(3);
    expect(ids(moveBefore(base, 'kpi-devices', 'kpi-offline'))).toEqual([
      'kpi-online',
      'kpi-offline',
      'kpi-devices',
      'kpi-ports',
    ]);
    expect(ids(moveBefore(base, 'kpi-ports', 'kpi-online'))).toEqual([
      'kpi-devices',
      'kpi-ports',
      'kpi-online',
      'kpi-offline',
    ]);
    expect(moveBefore(base, 'kpi-ports', 'kpi-ports')).toEqual(base);
    expect(moveBefore(base, 'x', 'kpi-ports')).toEqual(base);
  });
});
