import { describe, expect, it } from 'vitest';
import { intervalMinutes, intervalText, moveItem } from './automation-logic';

describe('automation logic', () => {
  it('reads intervals in minutes or hours', () => {
    expect(intervalMinutes('5', 'min')).toBe(5);
    expect(intervalMinutes('1,5', 'h')).toBe(90);
    expect(intervalMinutes('0', 'min')).toBeNull();
    expect(intervalMinutes('200', 'h')).toBeNull();
    expect(intervalMinutes('x', 'min')).toBeNull();
  });

  it('writes intervals', () => {
    expect(intervalText(5)).toBe('alle 5 min');
    expect(intervalText(120)).toBe('alle 2 h');
    expect(intervalText(90)).toBe('alle 1 h 30 min');
  });

  it('moves steps of a series', () => {
    expect(moveItem(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
    expect(moveItem(['a', 'b'], 0, 1)).toEqual(['b', 'a']);
  });
});
