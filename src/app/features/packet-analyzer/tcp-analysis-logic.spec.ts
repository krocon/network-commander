import { describe, expect, it } from 'vitest';
import { TcpConversationStats } from '../../core/models/capture.models';
import { hexToBytes, streamGraph, streamText, tcpRows } from './tcp-analysis-logic';

const stats: TcpConversationStats = {
  streamId: 0,
  src: '10.0.0.2:5000',
  dst: '10.0.0.1:443',
  packets: 5,
  bytes: 2048,
  durationSecs: 0.6,
  handshakeOk: true,
  handshakeMs: 11,
  teardown: 'rst',
  retransmissions: 1,
  dupAcks: 1,
  lostSegments: 0,
  avgRttMs: 5.5,
  minRttMs: 1,
  maxRttMs: 10,
  minWindow: 0,
  maxWindow: 65160,
  zeroWindowCount: 2,
  firstFrame: 1,
};

describe('tcp analysis logic', () => {
  it('names problems in words', () => {
    const [row] = tcpRows([stats]);
    expect(row.problems).toBe('Reset, 1 Retransmissions, 2× Zero Window');
    expect(row.handshake).toBe('ok (11,0 ms)');
    expect(row.teardown).toBe('RST');
    expect(
      tcpRows([
        { ...stats, handshakeOk: false, teardown: 'open', retransmissions: 0, zeroWindowCount: 0 },
      ])[0].problems,
    ).toBe('kein vollständiger Handshake');
  });

  it('builds the stream graphs', () => {
    const p = (time: number, fromClient: boolean, seq: number, extra = {}) => ({
      frame: 1,
      time,
      fromClient,
      seq,
      len: 100,
      rttMs: 2,
      window: 1000,
      retransmission: false,
      dupAck: false,
      lostSegment: false,
      ...extra,
    });
    const data = {
      streamId: 0,
      points: [
        p(0, true, 1000),
        p(0.05, false, 5000),
        p(0.12, true, 1100, { retransmission: true }),
      ],
    };
    const seq = streamGraph(data, 'sequence');
    expect(seq.series[0].data).toEqual([
      [0, 0],
      [0.12, 100],
    ]);
    expect(seq.series[2].data).toEqual([[0.12, 100]]);
    expect(streamGraph(data, 'throughput').series[0].data).toEqual([
      [0, 1000],
      [0.1, 1000],
    ]);
    expect(streamGraph(data, 'rtt').series[0].data).toHaveLength(3);
    expect(streamGraph(data, 'window').series[1].step).toBe(true);
  });

  it('writes the followed stream as ASCII, hex or raw', () => {
    const chunks = [
      { fromClient: true, hex: '474554200a', length: 5 },
      { fromClient: false, hex: '4f4b00', length: 3 },
    ];
    expect(hexToBytes('4f4b')).toEqual([0x4f, 0x4b]);
    expect(streamText(chunks, 'ascii', 'both')).toBe(
      '▶ Client → Server (5 Bytes)\nGET \n\n\n◀ Server → Client (3 Bytes)\nOK.',
    );
    expect(streamText(chunks, 'raw', 'server')).toBe('◀ Server → Client (3 Bytes)\n4f4b00');
    expect(streamText(chunks, 'hex', 'client')).toContain('00000000  47 45 54 20 0a');
  });
});
