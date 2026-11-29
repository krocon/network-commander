import { de } from '../../core/i18n/messages.de';
import { iface } from '../../../testing/fake-backend-api';
import {
  hostBounds,
  ipNumber,
  ipText,
  rangeError,
  rangeLabel,
  rangeSize,
  rangesFor,
  sameRange,
} from './scan-setup-logic';

describe('scan-setup-logic', () => {
  const en0 = iface('en0', '192.168.178.140');

  it('reads and writes IPv4 addresses', () => {
    expect(ipNumber('192.168.178.1')).toBe(3232281089);
    expect(ipText(3232281089)).toBe('192.168.178.1');
    for (const bad of ['', '1.2.3', '1.2.3.256', '1.2.3.x', '1..2.3', '01234.1.1.1']) {
      expect(ipNumber(bad), bad).toBeNull();
    }
    expect(ipNumber(' 10.0.0.1 ')).toBe(167772161);
  });

  it('checks a range like the backend', () => {
    expect(hostBounds(en0).map(ipText)).toEqual(['192.168.178.1', '192.168.178.254']);
    expect(rangeError('192.168.178.1', '192.168.178.100', en0, de)).toBeNull();
    expect(rangeError('192.168.178.9', '192.168.178.9', en0, de)).toBeNull();
    expect(rangeError('192.168.178', '192.168.178.9', en0, de)).toContain('„Von“');
    expect(rangeError('192.168.178.1', 'x', en0, de)).toContain('„Bis“');
    expect(rangeError('192.168.178.0', '192.168.178.9', en0, de)).toContain(
      '192.168.178.1 – 192.168.178.254',
    );
    expect(rangeError('192.168.179.1', '192.168.179.9', en0, de)).toContain('im Netz von en0');
    expect(rangeError('192.168.178.20', '192.168.178.10', en0, de)).toContain('vor');
    const big = iface('en7', '10.1.2.3', { prefix: 16 });
    expect(rangeError('10.1.0.1', '10.1.4.0', big, de)).toBeNull();
    expect(rangeError('10.1.0.1', '10.1.4.1', big, de)).toContain('1024');
  });

  it('labels, sizes and filters ranges', () => {
    const r = { first: '192.168.178.1', last: '192.168.178.100' };
    expect(rangeLabel(r)).toBe('192.168.178.1 – 192.168.178.100');
    expect(rangeSize(r)).toBe(100);
    expect(sameRange(r, { ...r })).toBe(true);
    expect(sameRange(r, null)).toBe(false);
    expect(rangesFor([r, { first: '10.0.0.1', last: '10.0.0.9' }], en0)).toEqual([r]);
  });
});
