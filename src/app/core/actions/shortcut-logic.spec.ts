import { ACTION_IDS } from './action-catalog';
import { KEYMAP } from './keymap';
import { KeyLike, eventKey, formatShortcut, matches, parseShortcut } from './shortcut-logic';

function key(change: Partial<KeyLike>): KeyLike {
  return {
    key: '',
    code: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...change,
  };
}

describe('shortcut logic', () => {
  it('parses the notation and refuses what is not one', () => {
    expect(parseShortcut('Mod+Alt+t')).toEqual({
      mod: true,
      ctrl: false,
      alt: true,
      shift: false,
      key: 'T',
    });
    expect(parseShortcut('Mod+,')?.key).toBe(',');
    for (const bad of ['', 'Mod+', 'Mod+Enter', 'Super+K', 'Mod+Mod+K']) {
      expect(parseShortcut(bad), bad).toBeNull();
    }
  });

  it('reads digits and letters from the physical key, punctuation from the character', () => {
    expect(eventKey(key({ key: '!', code: 'Digit1', shiftKey: true }))).toBe('1');
    expect(eventKey(key({ key: 'k', code: 'KeyK' }))).toBe('K');
    // ⌥T types † on a Mac
    expect(eventKey(key({ key: '†', code: 'KeyT', altKey: true }))).toBe('T');
    // a layout where the K key types something else: the character counts
    expect(eventKey(key({ key: 'л', code: 'KeyK' }))).toBe('Л');
    expect(eventKey(key({ key: ',', code: 'Comma' }))).toBe(',');
    expect(eventKey(key({ key: 'Enter', code: 'Enter' }))).toBe('');
  });

  it('Mod is ⌘ on macOS and Ctrl elsewhere, with exactly the modifiers named', () => {
    const k = parseShortcut('Mod+K');
    if (!k) throw new Error('no shortcut');
    expect(matches(key({ key: 'k', code: 'KeyK', metaKey: true }), k, true)).toBe(true);
    expect(matches(key({ key: 'k', code: 'KeyK', ctrlKey: true }), k, true)).toBe(false);
    expect(matches(key({ key: 'k', code: 'KeyK', ctrlKey: true }), k, false)).toBe(true);
    expect(matches(key({ key: 'k', code: 'KeyK', metaKey: true }), k, false)).toBe(false);
    expect(matches(key({ key: 'K', code: 'KeyK', metaKey: true, shiftKey: true }), k, true)).toBe(
      false,
    );
    expect(matches(key({ key: 'k', code: 'KeyK' }), k, true)).toBe(false);
  });

  it('shows shortcuts the way the platform writes them', () => {
    expect(formatShortcut('Mod+Alt+T', true)).toBe('⌥⌘T');
    expect(formatShortcut('Mod+Shift+N', true)).toBe('⇧⌘N');
    expect(formatShortcut('Mod+Alt+T', false)).toBe('Ctrl+Alt+T');
    expect(formatShortcut('nonsense', false)).toBe('');
  });

  it('every action has one valid shortcut and no two share one', () => {
    const seen = new Set<string>();
    for (const id of ACTION_IDS) {
      expect(parseShortcut(KEYMAP[id]), id).not.toBeNull();
      expect(seen.has(KEYMAP[id]), `${id} shares ${KEYMAP[id]}`).toBe(false);
      seen.add(KEYMAP[id]);
    }
  });
});
