/** Mirrors `ErrorCode` in src-tauri/src/error.rs. */
export type ErrorCode =
  | 'not_found'
  | 'permission_denied'
  | 'io'
  | 'invalid_input'
  | 'unsupported'
  | 'network_error'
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
  not_found: 'Pfad prüfen, dann erneut versuchen.',
  permission_denied: 'Rechte des Speicherorts prüfen.',
  io: 'Speicherort und freien Platz prüfen, dann erneut versuchen.',
  network_error: 'Netzwerkverbindung (WLAN oder Kabel) prüfen, dann erneut scannen.',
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
      return `Keine Berechtigung${where}`;
    case 'io':
      return `Ein-/Ausgabefehler: ${error.message}${where}`;
    case 'invalid_input':
      return `Eingabe nicht möglich: ${error.message}${where}`;
    case 'unsupported':
      return `Nicht unterstützt: ${error.message}`;
    case 'network_error':
      return `Netzwerk nicht nutzbar: ${error.message}`;
    case 'backend_unavailable':
      return 'Das Desktop-Backend ist nicht erreichbar (die Oberfläche läuft ohne Tauri)';
    default:
      return error.message;
  }
}
