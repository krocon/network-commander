import { Injectable, signal } from '@angular/core';

/** What is open in the shell right now. Not stored: a new start begins closed. */
@Injectable({ providedIn: 'root' })
export class UiStore {
  /** The notification centre in the right panel. */
  readonly notificationsOpen = signal(false);
  /** Raised to put the focus into the global search. */
  readonly searchFocus = signal(0);

  focusSearch(): void {
    this.searchFocus.update((n) => n + 1);
  }
}
