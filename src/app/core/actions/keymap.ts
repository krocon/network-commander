import { ActionId } from './action-catalog';

/**
 * Default shortcuts. `Mod` is ⌘ on macOS and Ctrl elsewhere; `Ctrl` is always the control key.
 * One action per shortcut (test).
 */
export const KEYMAP: Readonly<Record<ActionId, string>> = {
  SCAN_START: 'Mod+R',
  SCAN_STOP: 'Mod+.',
  SCAN_SETUP: 'Mod+Shift+R',
  CLEAR: 'Mod+Shift+L',
  EDIT_NAME: 'Mod+E',
  COPY_ROWS: 'Mod+C',
  COPY_IPS: 'Mod+Shift+C',
  PORT_SCAN_START: 'Mod+T',
  PORT_SCAN_SETUP: 'Mod+G',
  TOGGLE_DETAILS: 'Mod+I',
  OPEN_SEARCH: 'Mod+F',
  EXPORT_CSV: 'Mod+Shift+E',
  COLOR_SCHEME: 'Mod+Alt+T',
  OPEN_SETTINGS: 'Mod+,',
};
