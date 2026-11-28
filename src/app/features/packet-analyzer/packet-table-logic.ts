/** Pure logic of the packet table: the window cache, protocol colours and the columns. */
import { PacketRow, PacketSort } from '../../core/models/capture.models';

/** Rows fetched per request. */
export const BLOCK = 500;
/** Blocks held in the frontend at most (2000 rows). */
export const MAX_BLOCKS = 4;

/**
 * The rows of the packet table the frontend holds: a few blocks around what is on screen. Older
 * blocks are dropped (least recently used); the backend has all of them.
 */
export class PacketWindow {
  private readonly blocks = new Map<number, PacketRow[]>();
  private readonly pending = new Set<number>();

  constructor(private readonly maxBlocks = MAX_BLOCKS) {}

  blockOf(rowIndex: number): number {
    return Math.floor(rowIndex / BLOCK);
  }

  /** The row, or `undefined` while its block is not there. */
  get(rowIndex: number): PacketRow | undefined {
    const block = this.blocks.get(this.blockOf(rowIndex));
    if (!block) return undefined;
    // keep the block fresh
    this.blocks.delete(this.blockOf(rowIndex));
    this.blocks.set(this.blockOf(rowIndex), block);
    return block[rowIndex % BLOCK];
  }

  has(block: number): boolean {
    return this.blocks.has(block);
  }

  /** A block to fetch for this row, `null` when there or on its way. */
  want(rowIndex: number): number | null {
    const b = this.blockOf(rowIndex);
    if (this.blocks.has(b) || this.pending.has(b)) return null;
    this.pending.add(b);
    return b;
  }

  put(block: number, rows: PacketRow[]): void {
    this.pending.delete(block);
    this.blocks.delete(block);
    this.blocks.set(block, rows);
    while (this.blocks.size > this.maxBlocks) {
      const oldest = this.blocks.keys().next().value;
      if (oldest === undefined) break;
      this.blocks.delete(oldest);
    }
  }

  /** Drops a block so it is fetched again (it was filled while packets still came in). */
  dropBlock(block: number): void {
    this.blocks.delete(block);
  }

  /** A request that failed: may be asked again. */
  forget(block: number): void {
    this.pending.delete(block);
  }

  /** Replaces one row (a new mark or comment) where it is held. */
  update(number: number, change: Partial<PacketRow>): void {
    for (const rows of this.blocks.values()) {
      const i = rows.findIndex((r) => r.number === number);
      if (i >= 0) rows[i] = { ...rows[i], ...change };
    }
  }

  clear(): void {
    this.blocks.clear();
    this.pending.clear();
  }

  get size(): number {
    let n = 0;
    for (const rows of this.blocks.values()) n += rows.length;
    return n;
  }
}

/** CSS class of a protocol (tokens `--proto-*`); `''` = default colour. */
export function protocolClass(protocol: string): string {
  const p = protocol.toUpperCase();
  if (p.includes('MALFORMED') || p.includes('EXPERT')) return 'proto-err';
  if (p.startsWith('TLS') || p.startsWith('SSL') || p.startsWith('DTLS')) return 'proto-tls';
  if (p.startsWith('HTTP') || p === 'QUIC' || p === 'WEBSOCKET') return 'proto-http';
  if (['DNS', 'MDNS', 'LLMNR', 'NBNS'].includes(p)) return 'proto-dns';
  if (p.startsWith('ICMP')) return 'proto-icmp';
  if (p === 'ARP' || p === 'RARP') return 'proto-arp';
  if (p === 'TCP') return 'proto-tcp';
  if (p === 'UDP' || p === 'SSDP' || p === 'DHCP' || p === 'NTP') return 'proto-udp';
  return '';
}

export interface PacketColumn {
  readonly property: keyof PacketRow;
  readonly label: string;
  readonly width: number;
  readonly sort: PacketSort;
  readonly hidden?: boolean;
}

export const PACKET_COLUMNS: readonly PacketColumn[] = [
  { property: 'number', label: 'No.', width: 70, sort: 'number' },
  { property: 'timeRel', label: 'Time', width: 100, sort: 'time' },
  { property: 'source', label: 'Source', width: 150, sort: 'source' },
  { property: 'destination', label: 'Destination', width: 150, sort: 'destination' },
  { property: 'protocol', label: 'Protocol', width: 80, sort: 'protocol' },
  { property: 'length', label: 'Length', width: 70, sort: 'length' },
  { property: 'info', label: 'Info', width: 420, sort: 'info' },
  { property: 'tcpFlags', label: 'TCP Flags', width: 110, sort: 'tcpFlags', hidden: true },
  { property: 'srcPort', label: 'Source Port', width: 90, sort: 'srcPort', hidden: true },
  { property: 'dstPort', label: 'Destination Port', width: 110, sort: 'dstPort', hidden: true },
];

/** The text of a cell: times with six decimals, a mark and a comment shown in the number. */
export function cellText(row: PacketRow | undefined, property: keyof PacketRow): string {
  if (!row) return property === 'number' ? '…' : '';
  const value = row[property];
  if (property === 'timeRel') return (value as number).toFixed(6);
  if (property === 'number') return `${row.marked ? '★ ' : ''}${value}${row.comment ? ' ✎' : ''}`;
  if (value === null || value === undefined) return '';
  return String(value);
}

/** Columns not hidden, never none. */
export function shownColumns(hidden: ReadonlySet<string>): PacketColumn[] {
  const shown = PACKET_COLUMNS.filter((c) => !hidden.has(c.property));
  return shown.length ? shown : PACKET_COLUMNS.slice(0, 1);
}

export function defaultHidden(): Set<string> {
  return new Set(PACKET_COLUMNS.filter((c) => c.hidden).map((c) => c.property));
}
