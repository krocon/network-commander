import { ActionId } from './action-catalog';

/**
 * Default shortcuts. `Mod` is ⌘ on macOS and Ctrl elsewhere; `Ctrl` is always the control key.
 * One action per shortcut (test).
 */
export const KEYMAP: Readonly<Record<ActionId, string>> = {
  OPEN_SEARCH: 'Mod+K',
  COLOR_SCHEME: 'Mod+Alt+T',
  TOGGLE_SIDEBAR: 'Mod+B',
  TOGGLE_PROCESSES: 'Mod+J',
  TOGGLE_NOTIFICATIONS: 'Mod+Shift+N',
  DETECT_TOOLS: 'Mod+Shift+R',
  OPEN_SETTINGS: 'Mod+,',
  GO_1: 'Mod+1',
  GO_2: 'Mod+2',
  GO_3: 'Mod+3',
  GO_4: 'Mod+4',
  GO_5: 'Mod+5',
  GO_6: 'Mod+6',
  GO_7: 'Mod+7',
  GO_8: 'Mod+8',
  GO_9: 'Mod+9',
  SCANNER_START: 'Mod+Shift+S',
};
