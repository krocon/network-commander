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

/** The error in words for the user. */
export function describeError(error: AppError): string {
  const where = error.path ? `: ${error.path}` : '';
  switch (error.code) {
    case 'not_found':
      return `Datei nicht gefunden${where}`;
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
    case 'backend_unavailable':
      return 'Das Desktop-Backend ist nicht erreichbar (die Oberfläche läuft ohne Tauri)';
    default:
      return error.message;
  }
}
