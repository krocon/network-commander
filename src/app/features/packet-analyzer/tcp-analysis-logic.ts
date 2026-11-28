/** Pure logic of the TCP analysis: table rows, stream graphs and the followed stream as text. */
import {
  StreamChunk,
  TcpConversationStats,
  TcpStreamGraphData,
} from '../../core/models/capture.models';
import { ChartSpec } from '../../shared/chart/chart-logic';
import { formatBytes, formatMs } from '../../shared/format';
import { asciiChar, hexByte } from './hex-view-logic';

export interface TcpRow {
  readonly streamId: number;
  readonly endpoints: string;
  readonly packets: number;
  readonly bytes: string;
  readonly duration: string;
  readonly handshake: string;
  readonly teardown: string;
  readonly retransmissions: number;
  readonly dupAcks: number;
  readonly lost: number;
  readonly rtt: string;
  readonly window: string;
  /** Words for problems, so they are never only a colour. */
  readonly problems: string;
}

export function tcpRows(stats: readonly TcpConversationStats[]): TcpRow[] {
  return stats.map((s) => {
    const problems = [
      !s.handshakeOk && 'kein vollständiger Handshake',
      s.teardown === 'rst' && 'Reset',
      s.retransmissions > 0 && `${s.retransmissions} Retransmissions`,
      s.lostSegments > 0 && `${s.lostSegments} verlorene Segmente`,
      s.zeroWindowCount > 0 && `${s.zeroWindowCount}× Zero Window`,
    ].filter(Boolean);
    return {
      streamId: s.streamId,
      endpoints: `${s.src} → ${s.dst}`,
      packets: s.packets,
      bytes: formatBytes(s.bytes),
      duration: `${s.durationSecs.toFixed(3)} s`,
      handshake: s.handshakeOk ? `ok (${formatMs(s.handshakeMs)})` : 'unvollständig',
      teardown: { fin: 'FIN', rst: 'RST', open: 'offen' }[s.teardown],
      retransmissions: s.retransmissions,
      dupAcks: s.dupAcks,
      lost: s.lostSegments,
      rtt:
        s.avgRttMs === null
          ? '–'
          : `Ø ${formatMs(s.avgRttMs)} (${formatMs(s.minRttMs)}–${formatMs(s.maxRttMs)})`,
      window: s.minWindow === null ? '–' : `${s.minWindow}–${s.maxWindow}`,
      problems: problems.length ? problems.join(', ') : 'keine',
    };
  });
}

export type GraphKind = 'sequence' | 'rtt' | 'throughput' | 'window';

/** Time-sequence, RTT, throughput (bytes per 100 ms) or window of one stream. */
export function streamGraph(data: TcpStreamGraphData, kind: GraphKind): ChartSpec {
  const pts = data.points;
  const client = pts.filter((p) => p.fromClient);
  const server = pts.filter((p) => !p.fromClient);
  switch (kind) {
    case 'sequence': {
      const base = (list: typeof pts) => list.find((p) => p.seq !== null)?.seq ?? 0;
      const seq = (list: typeof pts, b: number) =>
        list.filter((p) => p.seq !== null).map((p) => [p.time, (p.seq ?? 0) - b] as const);
      const marks = pts.filter((p) => p.retransmission || p.dupAck || p.lostSegment);
      return {
        kind: 'scatter',
        x: 'value',
        xFormat: (v) => `${v.toFixed(2)} s`,
        zoom: true,
        axes: [{ name: 'Seq (relativ)', min: 0 }],
        series: [
          { name: 'Client → Server', data: seq(client, base(client)), color: 1 },
          { name: 'Server → Client', data: seq(server, base(server)), color: 2 },
          {
            name: 'Retransmission / Dup ACK / Verlust',
            data: marks.map(
              (p) => [p.time, (p.seq ?? 0) - base(p.fromClient ? client : server)] as const,
            ),
            color: 7,
          },
        ],
      };
    }
    case 'rtt':
      return {
        kind: 'line',
        x: 'value',
        xFormat: (v) => `${v.toFixed(2)} s`,
        zoom: true,
        axes: [{ name: 'RTT', format: (v) => formatMs(v), min: 0 }],
        series: [
          {
            name: 'RTT',
            data: pts.filter((p) => p.rttMs !== null).map((p) => [p.time, p.rttMs] as const),
            color: 3,
          },
        ],
      };
    case 'window':
      return {
        kind: 'line',
        x: 'value',
        xFormat: (v) => `${v.toFixed(2)} s`,
        zoom: true,
        axes: [{ name: 'Window', min: 0 }],
        series: [
          {
            name: 'Client',
            data: client.filter((p) => p.window !== null).map((p) => [p.time, p.window] as const),
            color: 1,
            step: true,
          },
          {
            name: 'Server',
            data: server.filter((p) => p.window !== null).map((p) => [p.time, p.window] as const),
            color: 2,
            step: true,
          },
        ],
      };
    case 'throughput': {
      const bucket = (list: typeof pts) => {
        const sums = new Map<number, number>();
        for (const p of list) {
          const b = Math.floor(p.time * 10) / 10;
          sums.set(b, (sums.get(b) ?? 0) + p.len);
        }
        return [...sums].sort((a, b) => a[0] - b[0]).map(([t, bytes]) => [t, bytes * 10] as const);
      };
      return {
        kind: 'line',
        x: 'value',
        xFormat: (v) => `${v.toFixed(1)} s`,
        zoom: true,
        axes: [{ name: 'Bytes/s', format: (v) => `${formatBytes(v)}/s`, min: 0 }],
        series: [
          { name: 'Client → Server', data: bucket(client), color: 1 },
          { name: 'Server → Client', data: bucket(server), color: 2 },
        ],
      };
    }
  }
}

export function hexToBytes(hex: string): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

export type StreamMode = 'ascii' | 'hex' | 'raw';
export type StreamDirection = 'both' | 'client' | 'server';

/** The stream as text; each chunk is headed by its direction, never only by colour. */
export function streamText(
  chunks: readonly StreamChunk[],
  mode: StreamMode,
  direction: StreamDirection,
): string {
  const parts: string[] = [];
  let offset = { client: 0, server: 0 };
  for (const c of chunks) {
    const side = c.fromClient ? 'client' : 'server';
    if (direction !== 'both' && direction !== side) continue;
    const head = c.fromClient ? '▶ Client → Server' : '◀ Server → Client';
    const bytes = hexToBytes(c.hex);
    let body: string;
    if (mode === 'raw') body = c.hex;
    else if (mode === 'ascii')
      body = bytes
        .map((b) =>
          b === 0x0a || b === 0x0d || b === 0x09 ? String.fromCharCode(b) : asciiChar(b),
        )
        .join('');
    else {
      const lines: string[] = [];
      for (let i = 0; i < bytes.length; i += 16) {
        const row = bytes.slice(i, i + 16);
        const at = (offset[side] + i).toString(16).padStart(8, '0');
        lines.push(
          `${at}  ${row.map(hexByte).join(' ').padEnd(47)}  ${row.map(asciiChar).join('')}`,
        );
      }
      body = lines.join('\n');
    }
    offset = { ...offset, [side]: offset[side] + bytes.length };
    parts.push(`${head} (${c.length} Bytes)\n${body}`);
  }
  return parts.join('\n\n');
}
