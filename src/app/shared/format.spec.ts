import { formatAgo, formatDuration } from './format';

describe('format', () => {
  it('writes durations in the unit that fits', () => {
    expect(formatDuration(400)).toBe('0,4 s');
    expect(formatDuration(12_900)).toBe('12 s');
    expect(formatDuration(185_000)).toBe('3 min 05 s');
    expect(formatDuration(7_620_000)).toBe('2 h 07 min');
    expect(formatDuration(-1)).toBe('–');
    expect(formatDuration(NaN)).toBe('–');
  });

  it('says how long ago something was', () => {
    const now = 1_700_000_000_000;
    expect(formatAgo(now - 10_000, now)).toBe('gerade eben');
    expect(formatAgo(now + 5_000, now)).toBe('gerade eben');
    expect(formatAgo(now - 5 * 60_000, now)).toBe('vor 5 min');
    expect(formatAgo(now - 3 * 3_600_000, now)).toBe('vor 3 h');
    expect(formatAgo(now - 3 * 86_400_000, now)).toMatch(/^\d{2}\.\d{2}\.\d{4}/);
  });
});

describe('units', () => {
  it('scales bit rates', async () => {
    const { formatBitrate } = await import('./format');
    expect(formatBitrate(941e6)).toBe('941 Mbit/s');
    expect(formatBitrate(1.25e9)).toBe('1,25 Gbit/s');
    expect(formatBitrate(42.7e9)).toBe('42,7 Gbit/s');
    expect(formatBitrate(850e3)).toBe('850 kbit/s');
    expect(formatBitrate(12)).toBe('12 bit/s');
    expect(formatBitrate(null)).toBe('–');
  });

  it('scales bytes, milliseconds and percentages', async () => {
    const { formatBytes, formatMs, formatPercent, formatSignedPercent } = await import('./format');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1,50 KB');
    expect(formatBytes(1_125_000_000)).toBe('1,05 GB');
    expect(formatMs(0.031)).toBe('0,031 ms');
    expect(formatMs(4.25)).toBe('4,3 ms');
    expect(formatPercent(0)).toBe('0 %');
    expect(formatPercent(0.23324)).toBe('0,23 %');
    expect(formatSignedPercent(12.5)).toBe('+12,5 %');
    expect(formatSignedPercent(-3)).toBe('−3,0 %');
    expect(formatSignedPercent(null)).toBe('–');
  });
});
