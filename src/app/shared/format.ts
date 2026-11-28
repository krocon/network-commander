/** Pure formatting helpers for times and durations (German). */

const TIME = new Intl.DateTimeFormat('de-DE', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const DATE_TIME = new Intl.DateTimeFormat('de-DE', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** `14:03:27` */
export function formatTime(ms: number): string {
  return TIME.format(new Date(ms));
}

/** `27.11.2026, 14:03` */
export function formatDateTime(ms: number): string {
  return DATE_TIME.format(new Date(ms));
}

/** A duration in words: `0,4 s`, `12 s`, `3 min 05 s`, `2 h 07 min`. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '–';
  if (ms < 1000) return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, '0')} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** How long ago `then` was, seen from `now`: `gerade eben`, `vor 5 min`, `vor 3 h`, else the date. */
export function formatAgo(then: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 45) return 'gerade eben';
  if (seconds < 3600) return `vor ${Math.max(1, Math.round(seconds / 60))} min`;
  if (seconds < 86_400) return `vor ${Math.round(seconds / 3600)} h`;
  return formatDateTime(then);
}

function decimal(value: number, digits: number): string {
  return value.toFixed(digits).replace('.', ',');
}

/** A bit rate: `850 kbit/s`, `941 Mbit/s`, `1,25 Gbit/s`; `–` for nothing. */
export function formatBitrate(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '–';
  const units: [number, string][] = [
    [1e12, 'Tbit/s'],
    [1e9, 'Gbit/s'],
    [1e6, 'Mbit/s'],
    [1e3, 'kbit/s'],
  ];
  for (const [factor, unit] of units) {
    if (Math.abs(bps) >= factor) {
      const v = bps / factor;
      return `${decimal(v, v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${unit}`;
    }
  }
  return `${Math.round(bps)} bit/s`;
}

/** Bytes in powers of 1024: `512 B`, `1,5 KB`, `12,3 MB`, `1,05 GB`. */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '–';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (Math.abs(v) >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0
    ? `${Math.round(v)} B`
    : `${decimal(v, v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

/** Milliseconds: `0,031 ms`, `4,2 ms`, `120 ms`. */
export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
  return `${decimal(ms, ms < 1 ? 3 : ms < 100 ? 1 : 0)} ms`;
}

/** A percentage: `0 %`, `0,23 %`, `12,5 %`. */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  if (value === 0) return '0 %';
  return `${decimal(value, Math.abs(value) < 1 ? 2 : 1)} %`;
}

/** A signed change: `+12,5 %`, `−3,0 %`. */
export function formatSignedPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '±';
  return `${sign}${formatPercent(Math.abs(value))}`;
}
