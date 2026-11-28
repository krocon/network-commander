/** Mirrors `ErrorCode` in src-tauri/src/error.rs. */
export type ErrorCode =
  | 'not_found'
  | 'permission_denied'
  | 'io'
  | 'invalid_input'
  | 'unknown_tool'
  | 'unknown_process'
  | 'process_failed'
  | 'storage'
  | 'unsupported'
  | 'auth_failed'
  | 'network_error'
  | 'tls_error'
  | 'keychain_error'
  | 'remote_error'
  | 'export_failed'
  | 'backend_unavailable'
  | 'unknown';

export interface AppError {
  code: ErrorCode;
  message: string;
  path?: string;
}

export function toAppError(e: unknown): AppError {
  if (typeof e === 'object' && e !== null && 'code' in e && 'message' in e) {
    return e as AppError;
  }
  return { code: 'unknown', message: String(e) };
}

/** What the user can do next, per code (shown after the message). */
export const NEXT_STEP: Readonly<Partial<Record<ErrorCode, string>>> = {
  not_found: 'Pfad prüfen oder Liste neu laden.',
  permission_denied: 'Rechte der Datei bzw. des Werkzeugs prüfen (Tools & Integrations).',
  io: 'Speicherort und freien Platz prüfen, dann erneut versuchen.',
  unknown_process: 'Prozessliste neu laden.',
  process_failed: 'Ausgabe im Prozess-Panel ansehen, dann erneut versuchen.',
  storage: 'Erneut versuchen; bleibt der Fehler, die App neu starten.',
  auth_failed: 'Token bzw. Benutzer und Passwort prüfen und die Verbindung testen.',
  network_error: 'URL und Netzwerk prüfen, dann die Verbindung testen.',
  tls_error: 'Zertifikat prüfen; nur im Labornetz „Zertifikat nicht prüfen“ wählen.',
  keychain_error: 'Schlüsselbund des Betriebssystems entsperren bzw. einrichten.',
  remote_error: 'Rechte des Zabbix-Benutzers prüfen.',
  export_failed: 'Erneut exportieren; bleibt der Fehler, ein anderes Format wählen.',
  backend_unavailable: 'Die App mit „pnpm tauri:dev“ starten.',
};

/** The error in words for the user, with the next step where there is one. */
export function describeError(error: AppError): string {
  const text = errorText(error);
  const next = NEXT_STEP[error.code];
  return next ? `${text} – ${next}` : text;
}

function errorText(error: AppError): string {
  const where = error.path ? `: ${error.path}` : '';
  switch (error.code) {
    case 'not_found':
      return error.path ? `Nicht gefunden${where}` : `Nicht gefunden: ${error.message}`;
    case 'permission_denied':
      return `Keine Berechtigung oder keine ausführbare Datei${where}`;
    case 'io':
      return `Ein-/Ausgabefehler: ${error.message}${where}`;
    case 'invalid_input':
      return `Eingabe nicht möglich: ${error.message}${where}`;
    case 'unknown_tool':
      return 'Dieses Werkzeug ist nicht bekannt';
    case 'unknown_process':
      return 'Dieser Prozess ist nicht mehr bekannt';
    case 'process_failed':
      return `Prozess fehlgeschlagen: ${error.message}${where}`;
    case 'storage':
      return `Die lokale Datenbank meldet einen Fehler: ${error.message}`;
    case 'unsupported':
      return `Nicht unterstützt: ${error.message}`;
    case 'auth_failed':
      return `Anmeldung abgelehnt: ${error.message}`;
    case 'network_error':
      return `Server nicht erreichbar: ${error.message}`;
    case 'tls_error':
      return `TLS-Verbindung fehlgeschlagen: ${error.message}`;
    case 'keychain_error':
      return `Schlüsselbund des Betriebssystems: ${error.message}`;
    case 'remote_error':
      return `Der Server meldet: ${error.message}`;
    case 'export_failed':
      return `Export fehlgeschlagen: ${error.message}`;
    case 'backend_unavailable':
      return 'Das Desktop-Backend ist nicht erreichbar (die Oberfläche läuft ohne Tauri)';
    default:
      return error.message;
  }
}
