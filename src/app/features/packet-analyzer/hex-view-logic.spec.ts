import { describe, expect, it } from 'vitest';
import { ProtocolNode } from '../../core/models/capture.models';
import {
  ancestors,
  asciiChar,
  deepestAt,
  hexByte,
  hexRows,
  nodeAt,
  pathKey,
  rangeOf,
  visibleNodes,
} from './hex-view-logic';

const node = (
  name: string,
  pos: number,
  size: number,
  children: ProtocolNode[] = [],
): ProtocolNode => ({
  name,
  showname: name,
  value: null,
  pos,
  size,
  children,
});

const layers = [
  node('frame', 0, 0, [node('frame.len', 0, 0)]),
  node('eth', 0, 14, [node('eth.dst', 0, 6), node('eth.src', 6, 6), node('eth.type', 12, 2)]),
  node('ip', 14, 20, [node('ip.src', 26, 4)]),
];

describe('hex view logic', () => {
  it('lays bytes out in rows of 16 with printable ASCII', () => {
    const rows = hexRows(Array.from({ length: 20 }, (_, i) => i + 60));
    expect(rows.map((r) => r.label)).toEqual(['0000', '0010']);
    expect(rows[1].bytes).toHaveLength(4);
    expect(hexByte(10)).toBe('0a');
    expect(asciiChar(0x41)).toBe('A');
    expect(asciiChar(0x0a)).toBe('.');
    expect(asciiChar(0x7f)).toBe('.');
  });

  it('finds the deepest field of a byte and its way there', () => {
    expect(deepestAt(layers, 7)).toEqual([1, 1]);
    expect(deepestAt(layers, 27)).toEqual([2, 0]);
    expect(deepestAt(layers, 20)).toEqual([2]);
    expect(deepestAt(layers, 99)).toBeNull();
    expect(nodeAt(layers, [1, 1])?.name).toBe('eth.src');
    expect(ancestors([2, 0])).toEqual(['2', '2.0']);
    expect(pathKey([1, 2])).toBe('1.2');
    expect(rangeOf(nodeAt(layers, [1, 2]))).toEqual([12, 14]);
    expect(rangeOf(nodeAt(layers, [0]))).toBeNull();
  });

  it('lists the visible nodes for the keyboard', () => {
    expect(visibleNodes(layers, new Set()).map((n) => pathKey(n.path))).toEqual(['0', '1', '2']);
    expect(visibleNodes(layers, new Set(['1'])).map((n) => [pathKey(n.path), n.depth])).toEqual([
      ['0', 0],
      ['1', 0],
      ['1.0', 1],
      ['1.1', 1],
      ['1.2', 1],
      ['2', 0],
    ]);
  });
});
