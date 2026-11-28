import { describe, expect, it } from 'vitest';
import {
  conversationFilter,
  endpointFilter,
  expertCounts,
  hierarchyRows,
  ioChart,
  lengthChart,
  timeRangeFilter,
} from './capture-stats-logic';

describe('capture statistics logic', () => {
  it('turns a zoomed range into a display filter', () => {
    expect(timeRangeFilter(2.5, 1)).toBe(
      'frame.time_relative >= 1.000000 && frame.time_relative <= 2.500000',
    );
    expect(timeRangeFilter(-1, 0.5)).toContain('>= 0.000000');
  });

  it('flattens the protocol hierarchy with depth and bars', () => {
    const rows = hierarchyRows([
      {
        protocol: 'eth',
        frames: 10,
        bytes: 1000,
        percent: 100,
        children: [{ protocol: 'ip', frames: 9, bytes: 900, percent: 90, children: [] }],
      },
    ]);
    expect(rows.map((r) => [r.key, r.protocol, r.depth, r.bar])).toEqual([
      ['0', 'eth', 0, 100],
      ['0.0', 'ip', 1, 90],
    ]);
  });

  it('builds filters from endpoints and conversations', () => {
    const ep = {
      address: '10.0.0.1',
      port: 443,
      packets: 1,
      bytes: 1,
      txPackets: 0,
      txBytes: 0,
      rxPackets: 0,
      rxBytes: 0,
    };
    expect(endpointFilter('tcp', ep)).toBe('ip.addr == 10.0.0.1 && tcp.port == 443');
    expect(endpointFilter('ipv6', { ...ep, address: 'fe80::1', port: null })).toBe(
      'ipv6.addr == fe80::1',
    );
    expect(endpointFilter('ethernet', { ...ep, address: 'aa:bb:cc:dd:ee:ff', port: null })).toBe(
      'eth.addr == aa:bb:cc:dd:ee:ff',
    );
    const conv = {
      a: '10.0.0.2:5000',
      b: '10.0.0.1:443',
      bToAFrames: 0,
      bToABytes: 0,
      aToBFrames: 0,
      aToBBytes: 0,
      frames: 0,
      bytes: 0,
      relStart: 0,
      duration: 0,
    };
    expect(conversationFilter('tcp', conv)).toBe(
      'ip.addr == 10.0.0.2 && ip.addr == 10.0.0.1 && tcp.port == 5000 && tcp.port == 443',
    );
    expect(conversationFilter('ipv4', { ...conv, a: '10.0.0.2', b: '10.0.0.1' })).toBe(
      'ip.addr == 10.0.0.2 && ip.addr == 10.0.0.1',
    );
  });

  it('charts I/O and lengths, counts expert info', () => {
    const io = ioChart([{ start: 0, end: 1, frames: 3, bytes: 300 }]);
    expect(io.zoom).toBe(true);
    expect(io.series[1].axis).toBe(1);
    expect(
      lengthChart([{ label: '40-79', count: 5, average: 60, percent: 50 }]).categories,
    ).toEqual(['40-79']);
    expect(
      expertCounts([
        {
          severity: 'warning',
          group: 'Sequence',
          protocol: 'TCP',
          summary: 'x',
          count: 3,
          firstFrame: 1,
        },
        {
          severity: 'error',
          group: 'Malformed',
          protocol: 'DNS',
          summary: 'y',
          count: 1,
          firstFrame: 2,
        },
      ]),
    ).toMatchObject({ warning: 3, error: 1, note: 0 });
  });
});
