import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type StatusKind = 'online' | 'offline' | 'warning' | 'unknown' | 'busy';

/** A state as dot and text: never colour alone. */
@Component({
  selector: 'app-status-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': 'kind()' },
  template: `<i></i><span><ng-content /></span>`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
      --dot: var(--status-unknown);
    }
    :host(.online) {
      --dot: var(--status-online);
    }
    :host(.offline) {
      --dot: var(--status-offline);
    }
    :host(.warning) {
      --dot: var(--status-warning);
    }
    :host(.busy) {
      --dot: var(--accent);
    }
    i {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--dot);
      flex: none;
    }
    :host(.unknown) i {
      background: transparent;
      border: 1.5px solid var(--dot);
    }
    :host(.busy) i {
      animation: pulse 1s ease-in-out infinite;
    }
    @keyframes pulse {
      50% {
        opacity: 0.3;
      }
    }
  `,
})
export class StatusBadge {
  readonly kind = input<StatusKind>('unknown');
}
