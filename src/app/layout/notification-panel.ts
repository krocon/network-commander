import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { X } from 'lucide';
import { Severity } from '../core/models/models';
import { EventsStore } from '../core/state/events.store';
import { UiStore } from '../core/state/ui.store';
import { formatDateTime } from '../shared/format';
import { Icon } from '../shared/icon';
import { StatusBadge, StatusKind } from '../shared/status-badge';

const KIND: Readonly<Record<Severity, StatusKind>> = {
  info: 'unknown',
  success: 'online',
  warning: 'warning',
  error: 'offline',
};
const WORD: Readonly<Record<Severity, string>> = {
  info: 'Hinweis',
  success: 'Erfolg',
  warning: 'Warnung',
  error: 'Fehler',
};

/** The notification centre in the right panel: the events of the backend, newest first. */
@Component({
  selector: 'app-notification-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, StatusBadge],
  host: { role: 'complementary', 'aria-label': 'Benachrichtigungen' },
  template: `
    <header>
      <h2>Benachrichtigungen</h2>
      <span class="grow"></span>
      <button type="button" [disabled]="store.unread() === 0" (click)="store.markAllRead()">
        Alle gelesen
      </button>
      <button
        type="button"
        aria-label="Benachrichtigungen schließen"
        (click)="ui.notificationsOpen.set(false)"
      >
        <app-icon [icon]="close" [size]="14" />
      </button>
    </header>
    @if (store.events().length === 0) {
      <p class="empty dim">Noch keine Ereignisse.</p>
    } @else {
      <ul>
        @for (event of store.events(); track event.id) {
          <li [class.unread]="!event.read">
            <app-status-badge [kind]="kind[event.severity]">{{
              word[event.severity]
            }}</app-status-badge>
            <span class="dim time">{{ time(event.createdAt) }}</span>
            <strong>{{ event.title }}</strong>
            @if (event.detail) {
              <span class="dim detail mono">{{ event.detail }}</span>
            }
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      width: 340px;
      min-height: 0;
      background: var(--bg-panel);
      border-left: 1px solid var(--border);
    }
    header {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 44px;
      padding: 0 8px 0 14px;
      border-bottom: 1px solid var(--border);
    }
    h2 {
      font-size: 13px;
    }
    .grow {
      flex: 1;
    }
    ul {
      flex: 1;
      margin: 0;
      padding: 0;
      list-style: none;
      overflow-y: auto;
    }
    li {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 2px 8px;
      padding: 9px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 12px;
    }
    li.unread {
      box-shadow: inset 2px 0 0 var(--accent);
      background: var(--bg-raised);
    }
    strong,
    .detail {
      grid-column: 1 / -1;
    }
    strong {
      font-size: 13px;
      font-weight: 600;
    }
    .detail {
      overflow-wrap: anywhere;
    }
    .empty {
      padding: 20px 14px;
    }
  `,
})
export class NotificationPanel {
  protected readonly store = inject(EventsStore);
  protected readonly ui = inject(UiStore);
  protected readonly close = X;
  protected readonly kind = KIND;
  protected readonly word = WORD;
  protected readonly time = formatDateTime;
}
