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
