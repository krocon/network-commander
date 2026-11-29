import { Messages } from '../i18n/messages.de';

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

/** The error in words for the user, with the next step where there is one. */
export function describeError(error: AppError, m: Messages): string {
  const text = errorText(error, m);
  const next = m.errors.next[error.code];
  return next ? `${text} – ${next}` : text;
}

function errorText(error: AppError, m: Messages): string {
  const where = error.path ? `: ${error.path}` : '';
  switch (error.code) {
    case 'not_found':
      return m.errors.notFound(error.path ?? error.message);
    case 'permission_denied':
      return `${m.errors.permissionDenied}${where}`;
    case 'io':
      return m.errors.io(`${error.message}${where}`);
    case 'invalid_input':
      return m.errors.invalidInput(`${error.message}${where}`);
    case 'unsupported':
      return m.errors.unsupported(error.message);
    case 'network_error':
      return m.errors.network(error.message);
    case 'backend_unavailable':
      return m.errors.backendUnavailable;
    default:
      return error.message;
  }
}
