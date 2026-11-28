import { describe, expect, it } from 'vitest';
import { packetRow } from '../../../testing/fake-backend-api';
import {
  BLOCK,
  PacketWindow,
  cellText,
  defaultHidden,
  protocolClass,
  shownColumns,
} from './packet-table-logic';

const block = (b: number) => Array.from({ length: BLOCK }, (_, i) => packetRow(b * BLOCK + i + 1));

describe('packet window', () => {
  it('asks for a block once and holds a few', () => {
    const w = new PacketWindow(2);
    expect(w.get(10)).toBeUndefined();
    expect(w.want(10)).toBe(0);
    expect(w.want(20)).toBeNull();
    w.put(0, block(0));
    expect(w.get(10)?.number).toBe(11);
    w.put(1, block(1));
    w.get(0);
    w.put(2, block(2));
    expect(w.has(0)).toBe(true);
    expect(w.has(1)).toBe(false);
    expect(w.size).toBe(2 * BLOCK);
    w.update(1, { marked: true });
    expect(w.get(0)?.marked).toBe(true);
    w.dropBlock(2);
    expect(w.has(2)).toBe(false);
    w.clear();
    expect(w.size).toBe(0);
    expect(w.want(BLOCK * 7)).toBe(7);
    w.forget(7);
    expect(w.want(BLOCK * 7)).toBe(7);
  });
});

describe('packet cells and colours', () => {
  it('colours protocols by family', () => {
    expect(protocolClass('TCP')).toBe('proto-tcp');
    expect(protocolClass('TLSv1.3')).toBe('proto-tls');
    expect(protocolClass('HTTP/2')).toBe('proto-http');
    expect(protocolClass('MDNS')).toBe('proto-dns');
    expect(protocolClass('ICMPv6')).toBe('proto-icmp');
    expect(protocolClass('ARP')).toBe('proto-arp');
    expect(protocolClass('DHCP')).toBe('proto-udp');
    expect(protocolClass('SMB2')).toBe('');
  });

  it('writes cells as text', () => {
    const row = packetRow(5, { marked: true, comment: 'x', timeRel: 1.5, srcPort: null });
    expect(cellText(row, 'number')).toBe('★ 5 ✎');
    expect(cellText(row, 'timeRel')).toBe('1.500000');
    expect(cellText(row, 'srcPort')).toBe('');
    expect(cellText(undefined, 'number')).toBe('…');
  });

  it('hides the port and flag columns at first', () => {
    expect(shownColumns(defaultHidden()).map((c) => c.label)).toEqual([
      'No.',
      'Time',
      'Source',
      'Destination',
      'Protocol',
      'Length',
      'Info',
    ]);
    expect(
      shownColumns(
        new Set([
          'number',
          'timeRel',
          'source',
          'destination',
          'protocol',
          'length',
          'info',
          'tcpFlags',
          'srcPort',
          'dstPort',
        ]),
      ),
    ).toHaveLength(1);
  });
});
