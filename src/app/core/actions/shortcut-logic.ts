/** Pure shortcut logic: the notation of `keymap.ts`, matching a key event, showing a shortcut. */

export interface Shortcut {
  readonly mod: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** One upper-case letter, a digit or a punctuation character. */
  readonly key: string;
}

/** What of a `KeyboardEvent` matters here. */
export interface KeyLike {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export function parseShortcut(text: string): Shortcut | null {
  const parts = text.split('+').map((p) => p.trim());
  const key = parts.pop();
  if (!key || [...key].length !== 1) return null;
  const known = new Set(['Mod', 'Ctrl', 'Alt', 'Shift']);
  if (parts.some((p) => !known.has(p)) || new Set(parts).size !== parts.length) return null;
  return {
    mod: parts.includes('Mod'),
    ctrl: parts.includes('Ctrl'),
    alt: parts.includes('Alt'),
    shift: parts.includes('Shift'),
    key: key.toUpperCase(),
  };
}

/**
 * The key of an event in the notation of a shortcut: digits and letters from `code` (independent of
 * layout, Shift and ⌥, which change `key`), punctuation from `key` (`,` is `,` on every layout).
 */
export function eventKey(event: KeyLike): string {
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(event.code);
  if (digit) return digit[1];
  if (/^[a-z]$/i.test(event.key)) return event.key.toUpperCase();
  const letter = /^Key([A-Z])$/.exec(event.code);
  if (letter && (event.altKey || [...event.key].length !== 1)) return letter[1];
  return [...event.key].length === 1 ? event.key.toUpperCase() : '';
}

export function matches(event: KeyLike, shortcut: Shortcut, mac: boolean): boolean {
  // on macOS `Ctrl` is a key of its own; elsewhere `Mod` is the control key
  const modifiers = mac
    ? event.metaKey === shortcut.mod && event.ctrlKey === shortcut.ctrl
    : event.ctrlKey === (shortcut.mod || shortcut.ctrl) && !event.metaKey;
  return (
    modifiers &&
    event.altKey === shortcut.alt &&
    event.shiftKey === shortcut.shift &&
    eventKey(event) === shortcut.key
  );
}

/** `⌥⌘T` on macOS, `Ctrl+Alt+T` elsewhere. */
export function formatShortcut(text: string, mac: boolean): string {
  const s = parseShortcut(text);
  if (!s) return '';
  if (mac) {
    return `${s.ctrl ? '⌃' : ''}${s.alt ? '⌥' : ''}${s.shift ? '⇧' : ''}${s.mod ? '⌘' : ''}${s.key}`;
  }
  const parts = [s.mod || s.ctrl ? 'Ctrl' : '', s.alt ? 'Alt' : '', s.shift ? 'Shift' : '', s.key];
  return parts.filter(Boolean).join('+');
}
