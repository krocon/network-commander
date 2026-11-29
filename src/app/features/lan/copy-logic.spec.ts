import { de } from '../../core/i18n/messages.de';
import { device } from '../../../testing/fake-backend-api';
import { addressesText, rowAddress, rowsText, selectedRows } from './copy-logic';
import { deviceColumns, toRows } from './lan-logic';

describe('copy-logic', () => {
  const rows = toRows(
    [
      device('192.168.178.1', { mac: 'DC:39:6F:4C:F5:4C', hostname: 'fritz.box', pingMs: 12.6 }),
      device('192.168.178.22', { hostname: 'tab\there\nline' }),
      device(null, {
        ipv6Local: ['fe80::1', 'fe80::2'],
        ipv6Global: ['2003:de::5'],
        mac: '00:86:21:F4:52:65',
      }),
      device(null, { ipv6Local: ['fe80::9'], mac: 'AC:9F:C3:A7:DB:BF' }),
    ],
    {},
    de,
  );
  const columns = deviceColumns(de).filter((c) =>
    ['ipv4', 'ipv6Local', 'hostname', 'ping'].includes(c.property),
  );

  it('keeps the shown order and leaves out keys not shown', () => {
    const keys = [rows[2].key, rows[0].key, 'gone'];
    expect(selectedRows(rows, keys).map((r) => r.key)).toEqual([rows[0].key, rows[2].key]);
    expect(selectedRows(rows, [])).toEqual([]);
  });

  it('writes rows tab-separated in the shown columns, without header', () => {
    const text = rowsText([rows[0], rows[1], rows[2]], columns);
    const lines = text.split('\n');
    expect(lines).toHaveLength(3);
    const order = columns.map((c) => c.property);
    const at = (line: string, property: string) =>
      line.split('\t')[order.indexOf(property as never)];
    expect(at(lines[0], 'ipv4')).toBe('192.168.178.1');
    expect(at(lines[0], 'ping')).toBe('13 ms');
    expect(at(lines[0], 'hostname')).toBe('fritz.box');
    // a name from the network cannot break the cells
    expect(at(lines[1], 'hostname')).toBe('tab here line');
    expect(lines[1].split('\t')).toHaveLength(columns.length);
    expect(at(lines[2], 'ipv6Local')).toBe('fe80::1 fe80::2');
    expect(rowsText([], columns)).toBe('');
  });

  it('copies IPv4, else the global, else the local IPv6 address, one per line', () => {
    expect(rows.map(rowAddress)).toEqual([
      '192.168.178.1',
      '192.168.178.22',
      '2003:de::5',
      'fe80::9',
    ]);
    expect(addressesText(rows.slice(0, 2))).toBe('192.168.178.1\n192.168.178.22');
  });
});
