import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { I18n } from '../i18n/i18n.service';
import { ACTION_IDS, ActionId, TEXT_ACTIONS } from './action-catalog';
import { KEYMAP } from './keymap';
import { Shortcut, formatShortcut, matches, parseShortcut } from './shortcut-logic';

export type ActionHandler = () => void;

/**
 * Runs actions and owns the one `keydown` listener of the app: a key that is the shortcut of an
 * action with a handler runs it. Handlers are registered by whoever can do the work (the shell).
 */
@Injectable({ providedIn: 'root' })
export class ActionService {
  private readonly document = inject(DOCUMENT);
  private readonly i18n = inject(I18n);
  private readonly handlers = new Map<ActionId, ActionHandler>();
  private readonly shortcuts: readonly (readonly [ActionId, Shortcut])[] = ACTION_IDS.flatMap(
    (id) => {
      const shortcut = parseShortcut(KEYMAP[id]);
      return shortcut ? [[id, shortcut] as const] : [];
    },
  );

  readonly mac = /mac|iphone|ipad/i.test(
    this.document.defaultView?.navigator.platform ??
      this.document.defaultView?.navigator.userAgent ??
      '',
  );

  constructor() {
    const onKey = (event: KeyboardEvent) => this.onKey(event);
    this.document.addEventListener('keydown', onKey);
    inject(DestroyRef).onDestroy(() => this.document.removeEventListener('keydown', onKey));
  }

  /** Registers handlers; returns a function that removes them again. */
  register(handlers: Partial<Record<ActionId, ActionHandler>>): () => void {
    const entries = Object.entries(handlers) as [ActionId, ActionHandler][];
    for (const [id, handler] of entries) this.handlers.set(id, handler);
    return () => {
      for (const [id, handler] of entries) {
        if (this.handlers.get(id) === handler) this.handlers.delete(id);
      }
    };
  }

  /** Runs an action; `false` when nobody handles it. */
  run(id: ActionId): boolean {
    const handler = this.handlers.get(id);
    handler?.();
    return handler !== undefined;
  }

  label(id: ActionId): string {
    return this.i18n.t().actions[id];
  }

  /** The shortcut of an action as the platform writes it. */
  shortcut(id: ActionId): string {
    return formatShortcut(KEYMAP[id], this.mac);
  }

  /** Label with shortcut, for `title` attributes. */
  hint(id: ActionId): string {
    return `${this.label(id)} (${this.shortcut(id)})`;
  }

  private onKey(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing) return;
    for (const [id, shortcut] of this.shortcuts) {
      if (!matches(event, shortcut, this.mac)) continue;
      if (TEXT_ACTIONS.has(id) && this.inText(event)) return;
      if (this.run(id)) {
        event.preventDefault();
        return;
      }
    }
  }

  /** The key belongs to text: typed in a field, or text is marked on the page. */
  private inText(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement | null;
    if (
      target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    )
      return true;
    return (this.document.getSelection()?.toString() ?? '') !== '';
  }
}
