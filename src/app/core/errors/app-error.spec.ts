import { de } from '../i18n/messages.de';
import { en } from '../i18n/messages.en';
import { describeError, toAppError } from './app-error';

describe('AppError', () => {
  it('keeps an error of the backend and wraps everything else', () => {
    const error = { code: 'not_found', message: 'x', path: '/a' };
    expect(toAppError(error)).toBe(error);
    expect(toAppError('boom')).toEqual({ code: 'unknown', message: 'boom' });
    expect(toAppError(null)).toEqual({ code: 'unknown', message: 'null' });
  });

  it('describes errors in German, with the path and the next step where there are some', () => {
    expect(describeError({ code: 'not_found', message: 'x', path: '/tmp/a.csv' }, de)).toBe(
      'Nicht gefunden: /tmp/a.csv – Pfad prüfen, dann erneut versuchen.',
    );
    expect(describeError({ code: 'network_error', message: 'keine Schnittstelle' }, de)).toBe(
      'Netzwerk nicht nutzbar: keine Schnittstelle – Netzwerkverbindung (WLAN oder Kabel) prüfen, dann erneut scannen.',
    );
    expect(describeError({ code: 'unsupported', message: 'nur macOS' }, de)).toBe(
      'Nicht unterstützt: nur macOS',
    );
    expect(describeError({ code: 'unknown', message: 'plain' }, de)).toBe('plain');
  });

  it('describes errors in English as well', () => {
    expect(describeError({ code: 'network_error', message: 'no interface' }, en)).toBe(
      'Network not usable: no interface – Check the network connection (Wi-Fi or cable), then scan again.',
    );
  });

  it('has a German and an English text for every code of the backend', () => {
    const rust = [
      'not_found',
      'permission_denied',
      'io',
      'invalid_input',
      'unsupported',
      'network_error',
    ] as const;
    for (const code of rust) {
      for (const m of [de, en]) {
        expect(describeError({ code, message: 'm' }, m), code).not.toBe('m');
      }
    }
  });
});
