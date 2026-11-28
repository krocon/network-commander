/**
 * Every action that has a keyboard shortcut. New shortcuts come only as an action here with a
 * default in `keymap.ts` and a handler registered at `ActionService`; never as an own `keydown`
 * handler on `document`. Ids are never renamed.
 */
export const ACTIONS = {
  SCAN_START: 'Netzwerk scannen',
  SCAN_STOP: 'Scan anhalten',
  SCAN_SETUP: 'Schnittstelle und Bereich wählen',
  CLEAR: 'Ergebnisse leeren',
  EDIT_NAME: 'Name und Kommentar bearbeiten',
  PORT_SCAN_START: 'Port-Scan des Geräts starten',
  PORT_SCAN_SETUP: 'Port-Scan einrichten',
  TOGGLE_DETAILS: 'Details ein-/ausblenden',
  OPEN_SEARCH: 'Suchen',
  EXPORT_CSV: 'Liste als CSV exportieren',
  COLOR_SCHEME: 'Farbschema wählen',
  OPEN_SETTINGS: 'Einstellungen öffnen',
} as const;

export type ActionId = keyof typeof ACTIONS;

export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];
