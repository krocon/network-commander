/**
 * Every action that has a keyboard shortcut. New shortcuts come only as an action here with a
 * default in `keymap.ts`, a label in the messages (`actions`) and a handler registered at
 * `ActionService`; never as an own `keydown` handler on `document`. Ids are never renamed.
 */
export const ACTION_IDS = [
  'SCAN_START',
  'SCAN_STOP',
  'SCAN_SETUP',
  'CLEAR',
  'EDIT_NAME',
  'PORT_SCAN_START',
  'PORT_SCAN_SETUP',
  'TOGGLE_DETAILS',
  'OPEN_SEARCH',
  'EXPORT_CSV',
  'COLOR_SCHEME',
  'OPEN_SETTINGS',
] as const;

export type ActionId = (typeof ACTION_IDS)[number];
