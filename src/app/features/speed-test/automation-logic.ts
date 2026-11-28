/** Pure logic of the automation tab: interval units, series steps and their order. */
import { SeriesItem } from '../../core/models/iperf.models';

export type IntervalUnit = 'min' | 'h';

/** Minutes of an interval typed in minutes or hours; `null` when outside 1 min – 7 days. */
export function intervalMinutes(value: string, unit: IntervalUnit): number | null {
  const n = Number(value.trim().replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  const minutes = Math.round(unit === 'h' ? n * 60 : n);
  return minutes >= 1 && minutes <= 7 * 24 * 60 ? minutes : null;
}

/** `alle 5 min`, `alle 2 h`, `alle 1 h 30 min`. */
export function intervalText(minutes: number): string {
  if (minutes < 60) return `alle ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `alle ${h} h` : `alle ${h} h ${m} min`;
}

/** `items` with the step at `index` moved by `step` (−1 up, +1 down); unchanged at the edges. */
export function moveItem<T>(items: readonly T[], index: number, step: -1 | 1): T[] {
  const target = index + step;
  if (index < 0 || index >= items.length || target < 0 || target >= items.length) return [...items];
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function emptyItem(profileId: number): SeriesItem {
  return { profileId, serverAddress: null, location: null };
}
