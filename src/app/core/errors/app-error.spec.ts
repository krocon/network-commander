import { describeError, toAppError } from './app-error';

describe('AppError', () => {
  it('keeps an error of the backend and wraps everything else', () => {
    const error = { code: 'not_found', message: 'x', path: '/a' };
    expect(toAppError(error)).toBe(error);
    expect(toAppError('boom')).toEqual({ code: 'unknown', message: 'boom' });
    expect(toAppError(null)).toEqual({ code: 'unknown', message: 'null' });
  });

  it('describes errors in German, with the path where there is one', () => {
    expect(describeError({ code: 'not_found', message: 'x', path: '/opt/nmap' })).toBe(
      'Nicht gefunden: /opt/nmap – Pfad prüfen oder Liste neu laden.',
    );
    expect(describeError({ code: 'not_found', message: 'Report 3 gibt es nicht' })).toBe(
      'Nicht gefunden: Report 3 gibt es nicht – Pfad prüfen oder Liste neu laden.',
    );
    expect(describeError({ code: 'process_failed', message: 'no answer within 10 s' })).toBe(
      'Prozess fehlgeschlagen: no answer within 10 s – Ausgabe im Prozess-Panel ansehen, dann erneut versuchen.',
    );
    expect(describeError({ code: 'unknown', message: 'plain' })).toBe('plain');
  });

  it('has a German text for every code of the backend', () => {
    const rust = [
      'not_found',
      'permission_denied',
      'io',
      'invalid_input',
      'unknown_tool',
      'unknown_process',
      'process_failed',
      'storage',
      'unsupported',
      'auth_failed',
      'network_error',
      'tls_error',
      'keychain_error',
      'remote_error',
      'export_failed',
    ] as const;
    for (const code of rust) {
      const text = describeError({ code, message: 'm' });
      expect(text, code).not.toBe('m');
    }
  });
});
