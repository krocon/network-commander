import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { AppEvent } from '../models/models';

/** Events held in the frontend; the database keeps more. */
export const MAX_EVENTS = 200;

/** The activity feed and notification centre: events of the backend, newest first. */
@Injectable({ providedIn: 'root' })
export class EventsStore {
  private readonly api = inject(BackendApi);

  readonly events = signal<AppEvent[]>([]);
  readonly unread = computed(() => this.events().filter((e) => !e.read).length);

  private started = false;
  private off: (() => void) | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.off?.());
  }

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      this.off = await this.api.onAppEvent((event) =>
        this.events.update((list) =>
          list.some((e) => e.id === event.id) ? list : [event, ...list].slice(0, MAX_EVENTS),
        ),
      );
      const listed = await this.api.listEvents(MAX_EVENTS);
      this.events.update((now) => {
        const known = new Set(listed.map((e) => e.id));
        return [...now.filter((e) => !known.has(e.id)), ...listed].slice(0, MAX_EVENTS);
      });
    } catch {
      // no backend: no events
    }
  }

  async markAllRead(): Promise<void> {
    if (this.unread() === 0) return;
    this.events.update((list) => list.map((e) => (e.read ? e : { ...e, read: true })));
    await this.api.markEventsRead().catch(() => undefined);
  }
}
