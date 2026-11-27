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
      'Datei nicht gefunden: /opt/nmap',
    );
    expect(describeError({ code: 'process_failed', message: 'no answer within 10 s' })).toBe(
      'Prozess fehlgeschlagen: no answer within 10 s',
    );
    expect(describeError({ code: 'unknown', message: 'plain' })).toBe('plain');
  });
});
