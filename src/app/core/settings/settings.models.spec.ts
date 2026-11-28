import { placementList, DEFAULT_SETTINGS, mergeSettings } from './settings.models';

describe('mergeSettings', () => {
  it('gives the defaults for nothing and for nonsense', () => {
    for (const saved of [null, undefined, 'x', 7, [], [1]]) {
      expect(mergeSettings(saved)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('keeps valid values and repairs broken ones one by one', () => {
    const merged = mergeSettings({
      themeSelection: { mode: 'fixed', theme: 'amber', light: 'LIGHT!', dark: 'matrix' },
      sidebarCollapsed: true,
      processPanelOpen: 'yes',
      processPanelHeight: 9999,
      unknown: 1,
    });
    expect(merged).toEqual({
      themeSelection: { mode: 'fixed', theme: 'amber', light: 'light', dark: 'matrix' },
      sidebarCollapsed: true,
      processPanelOpen: false,
      processPanelHeight: 640,
      scannerConfirmedTargets: [],
      captureFilterHistory: [],
      packetColumnsHidden: null,
      activeProjectId: 1,
      dashboardLayout: null,
    });
    expect(
      mergeSettings({ scannerConfirmedTargets: ['10.0.0.0/24', 3, '', 'x'.repeat(300)] })
        .scannerConfirmedTargets,
    ).toEqual(['10.0.0.0/24']);
    expect(mergeSettings({ processPanelHeight: NaN }).processPanelHeight).toBe(260);
    expect(mergeSettings({ processPanelHeight: 10.4 }).processPanelHeight).toBe(140);
  });

  it('takes the active project and a dashboard layout, and repairs both', () => {
    expect(mergeSettings({ activeProjectId: 4 }).activeProjectId).toBe(4);
    for (const bad of [0, -1, 1.5, '4', null]) {
      expect(mergeSettings({ activeProjectId: bad }).activeProjectId).toBe(1);
    }
    expect(
      mergeSettings({
        dashboardLayout: [
          { id: 'kpi-devices', size: 2 },
          { id: 'kpi-devices', size: 1 },
          { id: 'Bad Id!', size: 1 },
          { id: 'feed', size: 7 },
          'x',
        ],
      }).dashboardLayout,
    ).toEqual([
      { id: 'kpi-devices', size: 2 },
      { id: 'feed', size: 1 },
    ]);
    expect(mergeSettings({ dashboardLayout: 'all' }).dashboardLayout).toBeNull();
    expect(placementList([])).toEqual([]);
  });
});
