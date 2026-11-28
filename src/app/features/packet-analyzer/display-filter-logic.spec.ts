import { describe, expect, it } from 'vitest';
import {
  combine,
  completable,
  fieldFilter,
  filterValue,
  remember,
  replaceToken,
  tokenAt,
} from './display-filter-logic';

describe('display filter logic', () => {
  it('finds the word at the cursor and replaces it', () => {
    const text = 'tcp.port == 443 && ip.sr';
    const t = tokenAt(text, text.length);
    expect(t).toEqual({ start: 19, end: 24, word: 'ip.sr' });
    expect(replaceToken(text, t, 'ip.src')).toEqual({
      text: 'tcp.port == 443 && ip.src',
      cursor: 25,
    });
    const mid = tokenAt('dn == 1', 1);
    expect(replaceToken('dn == 1', mid, 'dns.flags')).toEqual({
      text: 'dns.flags == 1',
      cursor: 9,
    });
    expect(tokenAt('', 0).word).toBe('');
  });

  it('completes field names, not operators or numbers', () => {
    expect(completable('ip.s')).toBe(true);
    expect(completable('contains')).toBe(false);
    expect(completable('443')).toBe(false);
    expect(completable('')).toBe(false);
  });

  it('keeps 20 filters without repeats', () => {
    let h: string[] = [];
    for (let i = 0; i < 25; i++) h = remember(h, `f${i}`);
    expect(h).toHaveLength(20);
    expect(remember(h, 'f3')[0]).toBe('f3');
    expect(remember(h, 'f3').filter((x) => x === 'f3')).toHaveLength(1);
    expect(remember(h, '  ')).toEqual(h);
  });

  it('builds filters from values', () => {
    expect(fieldFilter('ip.src', '10.0.0.1')).toBe('ip.src == 10.0.0.1');
    expect(fieldFilter('tcp.port', '443', '!=')).toBe('tcp.port != 443');
    expect(fieldFilter('http.host', 'a"b')).toBe('http.host == "a\\"b"');
    expect(fieldFilter('tcp', null)).toBe('tcp');
    expect(filterValue('fe80::1')).toBe('fe80::1');
    expect(combine('tcp', 'ip.addr == 1.1.1.1', '&&')).toBe('(tcp) && ip.addr == 1.1.1.1');
    expect(combine('', 'dns', '||')).toBe('dns');
  });
});
