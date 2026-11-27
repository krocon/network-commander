import { DEFAULT_SETTINGS, mergeSettings } from './settings.models';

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
    });
    expect(mergeSettings({ processPanelHeight: NaN }).processPanelHeight).toBe(260);
    expect(mergeSettings({ processPanelHeight: 10.4 }).processPanelHeight).toBe(140);
  });
});
