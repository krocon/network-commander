import { device, scanState } from '../../../testing/fake-backend-api';
import {
  DEVICE_COLUMNS,
  compareIp,
  comparePing,
  countText,
  deviceKey,
  devicesCsv,
  phaseText,
  pingText,
  scanTitle,
  searchRows,
  toRow,
  toRows,
} from './lan-logic';

describe('lan-logic', () => {
  it('keys a device by MAC, else IPv4, else IPv6', () => {
    expect(deviceKey(device('10.0.0.2', { mac: 'AA:BB:CC:00:11:22' }))).toBe('AA:BB:CC:00:11:22');
    expect(deviceKey(device('10.0.0.2'))).toBe('10.0.0.2');
    expect(deviceKey(device(null, { ipv6Global: ['2003::1'] }))).toBe('2003::1');
  });

  it('builds rows: the user name wins, IPv6 lists are shortened, roles named', () => {
    const d = device('192.168.178.1', {
      mac: 'DC:39:6F:4C:F5:4C',
      hostname: 'fritz.box',
      vendor: 'AVM GmbH',
      ipv6Local: ['fe80::1', 'fe80::2', 'fe80::3'],
      isGateway: true,
      pingMs: 2.4,
    });
    const row = toRow(d, {});
    expect(row).toMatchObject({
      key: 'DC:39:6F:4C:F5:4C',
      ipv4: '192.168.178.1',
      ipv6Local: 'fe80::1 (+2)',
      ipv6Global: '',
      hostname: 'fritz.box',
      vendor: 'AVM GmbH',
      role: 'Router',
      ping: 2.4,
      comment: '',
    });
    const labelled = toRow(d, { 'DC:39:6F:4C:F5:4C': { name: 'Router Keller', comment: 'alt' } });
    expect(labelled.hostname).toBe('Router Keller');
    expect(labelled.comment).toBe('alt');
    expect(toRow(device('10.0.0.9', { isSelf: true }), {}).role).toBe('Dieser Rechner');
    expect(
      toRow(device('10.0.0.9', { randomMac: true, mac: 'DE:00:00:00:00:01' }), {}).vendor,
    ).toBe('Private Adresse');
  });

  it('sorts addresses as numbers and pings fast first', () => {
    const ips = ['192.168.178.100', '192.168.178.9', '', '10.0.0.1'];
    expect([...ips].sort(compareIp)).toEqual(['10.0.0.1', '192.168.178.9', '192.168.178.100', '']);
    expect([null, 30, 2].sort(comparePing)).toEqual([2, 30, null]);
  });

  it('searches visible columns and every name and address of the device', () => {
    const rows = toRows(
      [
        device('192.168.178.4', { hostname: 'proxmox.fritz.box', vendor: 'LCFC' }),
        device('192.168.178.46', {
          hostname: 'Tower.fritz.box',
          netbiosName: 'TOWER',
          netbiosGroup: 'WORKGROUP',
          ipv6Global: ['2003:de::46', '2003:de::47'],
        }),
      ],
      {},
    );
    expect(searchRows(rows, DEVICE_COLUMNS, '').length).toBe(2);
    expect(searchRows(rows, DEVICE_COLUMNS, 'PROXMOX').map((r) => r.ipv4)).toEqual([
      '192.168.178.4',
    ]);
    expect(searchRows(rows, DEVICE_COLUMNS, 'workgroup tower').length).toBe(1);
    // the second IPv6 address is not in the cell, but is found
    expect(searchRows(rows, DEVICE_COLUMNS, '2003:de::47').length).toBe(1);
    expect(searchRows(rows, DEVICE_COLUMNS, '178.4 tower').length).toBe(1);
    expect(searchRows(rows, DEVICE_COLUMNS, 'nothing').length).toBe(0);
  });

  it('writes title, phase, count and ping texts', () => {
    expect(scanTitle(scanState([]))).toBe('Scan von 192.168.178.1 bis 192.168.178.254');
    expect(scanTitle({ ...scanState([]), network: null })).toBe('Noch kein Scan');
    expect(phaseText(scanState([]))).toBe('Fertig in 4 s');
    expect(phaseText(scanState([], { finishedAt: 1_700_000_004_250 }))).toBe('Fertig in 4,3 s');
    expect(phaseText(scanState([], { phase: 'discovering' }))).toBe('Suche Geräte …');
    expect(phaseText(scanState([], { phase: 'failed', error: 'kaputt' }))).toBe('kaputt');
    expect(countText(53, 53)).toBe('Geräte: 53');
    expect(countText(3, 53)).toBe('Geräte: 3 von 53');
    expect(pingText(null)).toBe('');
    expect(pingText(0.4)).toBe('< 1 ms');
    expect(pingText(12.6)).toBe('13 ms');
  });

  it('exports every IPv6 address to CSV, formulas defused', () => {
    const rows = toRows(
      [device('10.0.0.2', { hostname: '=evil', ipv6Local: ['fe80::1', 'fe80::2'], pingMs: 3 })],
      {},
    );
    const csv = devicesCsv(rows, DEVICE_COLUMNS.slice(0, 6));
    expect(csv.split('\r\n')[0]).toBe(
      'IPv4-Adresse,IPv6 lokal,IPv6 global,MAC-Adresse,Hostname,Ping',
    );
    expect(csv.split('\r\n')[1]).toBe("10.0.0.2,fe80::1 fe80::2,,,'=evil,3");
  });
});
