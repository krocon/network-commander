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
