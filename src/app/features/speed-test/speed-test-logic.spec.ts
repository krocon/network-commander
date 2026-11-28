import { describe, expect, it } from 'vitest';
import { speedConfig, speedTest } from '../../../testing/fake-backend-api';
import { IntervalPoint } from '../../core/models/iperf.models';
import {
  DEFAULT_SPEED_FORM,
  appendPoints,
  checkSpeedForm,
  formOfConfig,
  historyRows,
  lastMeasured,
  liveFigures,
  speedChart,
} from './speed-test-logic';

function p(
  seq: number,
  direction: 'upload' | 'download',
  bps: number,
  extra: Partial<IntervalPoint> = {},
): IntervalPoint {
  return {
    seq,
    startSec: seq,
    endSec: seq + 1,
    direction,
    bps,
    bytes: bps / 8,
    retransmits: null,
    jitterMs: null,
    lostPackets: null,
    totalPackets: null,
    ...extra,
  };
}

describe('speed test form', () => {
  it('builds a config and explains UDP without a bandwidth', () => {
    const check = checkSpeedForm({
      ...DEFAULT_SPEED_FORM,
      serverAddress: 'iperf.example.net',
      mode: 'udpClient',
    });
    expect(check.errors).toEqual([]);
    expect(check.config).toMatchObject({
      protocol: 'udp',
      port: 5201,
      durationSecs: 10,
      targetBandwidthMbps: null,
    });
    expect(check.notes).toHaveLength(1);
    expect(formOfConfig(check.config!).serverAddress).toBe('iperf.example.net');
  });

  it('refuses networks, options and values out of range', () => {
    const bad = checkSpeedForm({
      ...DEFAULT_SPEED_FORM,
      serverAddress: '10.0.0.0/24',
      port: '70000',
      intervalSecs: '0,01',
      dscp: '64',
      tcpMss: '1400',
      mode: 'udpClient',
    });
    expect(bad.config).toBeNull();
    expect(bad.errors).toHaveLength(5);
    expect(checkSpeedForm({ ...DEFAULT_SPEED_FORM, serverAddress: '-c x' }).config).toBeNull();
    expect(checkSpeedForm({ ...DEFAULT_SPEED_FORM, serverAddress: '' }).errors[0]).toBe(
      'Serveradresse angeben',
    );
  });
});

describe('live figures and chart', () => {
  it('keeps upload and download apart', () => {
    const points = [
      p(0, 'upload', 100),
      p(0, 'download', 50),
      p(1, 'upload', 300),
      p(1, 'download', 70),
    ];
    const f = liveFigures(points, 'bidirectional');
    expect(f.directions).toEqual([
      { direction: 'upload', current: 300, avg: 200, max: 300, min: 100 },
      { direction: 'download', current: 70, avg: 60, max: 70, min: 50 },
    ]);
    expect(f.seconds).toBe(2);
    const spec = speedChart(points, 'bidirectional', 'tcp');
    expect(spec.series.map((s) => s.name)).toEqual(['Upload', 'Download']);
  });

  it('adds jitter for UDP and retransmissions for TCP, and loss over all intervals', () => {
    const udp = [
      p(0, 'download', 10, { jitterMs: 0.1, lostPackets: 1, totalPackets: 100 }),
      p(1, 'download', 10, { jitterMs: 0.3, lostPackets: 0, totalPackets: 100 }),
    ];
    const f = liveFigures(udp, 'reverse');
    expect(f.jitterMs).toBe(0.3);
    expect(f.lossPct).toBe(0.5);
    expect(speedChart(udp, 'reverse', 'udp').series.at(-1)).toMatchObject({
      name: 'Jitter',
      axis: 1,
    });
    const tcp = [p(0, 'upload', 10, { retransmits: 2 })];
    expect(liveFigures(tcp, 'tcpClient').retransmits).toBe(2);
    expect(speedChart(tcp, 'tcpClient', 'tcp').series.at(-1)).toMatchObject({
      name: 'Retransmissions',
      kind: 'bar',
    });
  });

  it('bounds the live points', () => {
    expect(
      appendPoints([p(0, 'upload', 1)], [p(1, 'upload', 2), p(2, 'upload', 3)], 2).map(
        (x) => x.seq,
      ),
    ).toEqual([1, 2]);
  });
});

describe('history', () => {
  it('shows tests as text rows and finds the last measured one', () => {
    const tests = [
      speedTest(2, { status: 'failed' }),
      speedTest(1, { location: 'Büro', config: speedConfig({ mode: 'reverse', protocol: 'udp' }) }),
    ];
    const rows = historyRows(tests);
    expect(rows[1]).toMatchObject({
      location: 'Büro',
      mode: 'Reverse UDP',
      upload: '900 Mbit/s',
      status: 'abgeschlossen',
    });
    expect(lastMeasured(tests)?.id).toBe(1);
  });
});
