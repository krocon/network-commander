/** Pure logic of the hex and ASCII view and its link to the protocol tree. */
import { ProtocolNode } from '../../core/models/capture.models';

export interface HexRow {
  readonly offset: number;
  /** Text of the offset: `0000`. */
  readonly label: string;
  readonly bytes: readonly number[];
}

export function hexRows(bytes: readonly number[], width = 16): HexRow[] {
  const rows: HexRow[] = [];
  for (let o = 0; o < bytes.length; o += width) {
    rows.push({
      offset: o,
      label: o.toString(16).padStart(4, '0'),
      bytes: bytes.slice(o, o + width),
    });
  }
  return rows;
}

export function hexByte(b: number): string {
  return b.toString(16).padStart(2, '0');
}

/** A byte as an ASCII character; anything not printable is `.`. */
export function asciiChar(b: number): string {
  return b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
}

/** A node gets a stable key from its path of child indexes. */
export type NodePath = readonly number[];

export function pathKey(path: NodePath): string {
  return path.join('.');
}

export function nodeAt(layers: readonly ProtocolNode[], path: NodePath): ProtocolNode | null {
  let list = layers;
  let node: ProtocolNode | null = null;
  for (const i of path) {
    node = list[i] ?? null;
    if (!node) return null;
    list = node.children;
  }
  return node;
}

/** The deepest node whose byte range holds `offset` (fields of size 0 never do). */
export function deepestAt(layers: readonly ProtocolNode[], offset: number): NodePath | null {
  const walk = (list: readonly ProtocolNode[], path: number[]): number[] | null => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (n.size > 0 && offset >= n.pos && offset < n.pos + n.size) {
        return walk(n.children, [...path, i]) ?? [...path, i];
      }
    }
    return null;
  };
  // the frame layer covers everything: prefer the deeper layers after it
  return walk(layers, []);
}

/** Keys of every node on the way to `path` (to open them in the tree). */
export function ancestors(path: NodePath): string[] {
  return path.map((_, i) => pathKey(path.slice(0, i + 1)));
}

/** The byte range of a node, `null` when it has none. */
export function rangeOf(node: ProtocolNode | null): [number, number] | null {
  return node && node.size > 0 ? [node.pos, node.pos + node.size] : null;
}

/** Visible tree nodes in order, for keyboard navigation. */
export function visibleNodes(
  layers: readonly ProtocolNode[],
  open: ReadonlySet<string>,
): { path: number[]; depth: number }[] {
  const out: { path: number[]; depth: number }[] = [];
  const walk = (list: readonly ProtocolNode[], path: number[]) => {
    list.forEach((n, i) => {
      const p = [...path, i];
      out.push({ path: p, depth: path.length });
      if (n.children.length && open.has(pathKey(p))) walk(n.children, p);
    });
  };
  walk(layers, []);
  return out;
}
