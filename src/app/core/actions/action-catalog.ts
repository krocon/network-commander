/**
 * Every action that has a keyboard shortcut. New shortcuts come only as an action here with a
 * default in `keymap.ts` and a handler registered at `ActionService`; never as an own `keydown`
 * handler on `document`. Ids are never renamed.
 */
export const ACTIONS = {
  OPEN_SEARCH: 'Suche öffnen',
  COLOR_SCHEME: 'Farbschema wählen',
  TOGGLE_SIDEBAR: 'Seitenleiste ein-/ausklappen',
  TOGGLE_PROCESSES: 'Prozesse ein-/ausblenden',
  TOGGLE_NOTIFICATIONS: 'Benachrichtigungen ein-/ausblenden',
  DETECT_TOOLS: 'Werkzeuge neu erkennen',
  OPEN_SETTINGS: 'Einstellungen öffnen',
  GO_1: 'Dashboard',
  GO_2: 'Packet Analyzer',
  GO_3: 'Network Scanner',
  GO_4: 'Network Monitoring',
  GO_5: 'Speed Test',
  GO_6: 'Network Topology',
  GO_7: 'Reports & History',
  GO_8: 'Tools & Integrations',
  GO_9: 'Settings',
  SCANNER_START: 'Network Scanner: Scan starten',
} as const;

export type ActionId = keyof typeof ACTIONS;

export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];
