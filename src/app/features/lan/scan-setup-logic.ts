/** Pure logic of the scan setup dialog: checks a range the way the backend does. */

import { Messages, de } from '../../core/i18n/messages.de';
import { LanInterface, LanRange } from '../../core/models/models';

/** Most addresses one scan probes (a /22), as in Rust (`network::MAX_ADDRESSES`). */
export const MAX_ADDRESSES = 1024;

/** `192.168.178.1` → number; `null` for anything that is no IPv4 address. */
export function ipNumber(text: string): number | null {
  const parts = text.trim().split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    n = n * 256 + Number(part);
  }
  return n;
}

export function ipText(n: number): string {
  return [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join('.');
}

/** First and last host address of the subnet of an interface. */
export function hostBounds(iface: LanInterface): [number, number] {
  const ip = ipNumber(iface.address) ?? 0;
  const size = 2 ** (32 - iface.prefix);
  const network = Math.floor(ip / size) * size;
  return iface.prefix >= 31 ? [network, network + size - 1] : [network + 1, network + size - 2];
}

/** What is wrong with a range, in words of `m`; `null` when it can be scanned. */
export function rangeError(
  first: string,
  last: string,
  iface: LanInterface,
  m: Messages,
): string | null {
  const a = ipNumber(first);
  const b = ipNumber(last);
  if (a === null) return m.setup.errFrom;
  if (b === null) return m.setup.errTo;
  const [low, high] = hostBounds(iface);
  if (a < low || a > high || b < low || b > high) {
    return m.setup.errOutside(iface.name, ipText(low), ipText(high));
  }
  if (a > b) return m.setup.errOrder;
  if (b - a + 1 > MAX_ADDRESSES) return m.setup.errSize(MAX_ADDRESSES);
  return null;
}

/** Number of addresses of a valid range. */
export function rangeSize(range: LanRange): number {
  return (ipNumber(range.last) ?? 0) - (ipNumber(range.first) ?? 0) + 1;
}

export function rangeLabel(range: LanRange): string {
  return `${range.first} – ${range.last}`;
}

export function sameRange(a: LanRange | null, b: LanRange | null): boolean {
  return a?.first === b?.first && a?.last === b?.last;
}

/** The range of the interface without a choice of its own. */
export function defaultRange(iface: LanInterface): LanRange {
  return { first: iface.first, last: iface.last };
}

/** The saved ranges that fit the subnet of the interface. */
export function rangesFor(ranges: readonly LanRange[], iface: LanInterface): LanRange[] {
  return ranges.filter((r) => rangeError(r.first, r.last, iface, de) === null);
}
