import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { Copy } from 'lucide';
import { Icon } from '../../shared/icon';
import { CopyResult, copyText } from './integrations-logic';

/** Copies a command; says „Kopiert“ (or why not) in a live region for screen readers too. */
@Component({
  selector: 'app-copy-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <button
      type="button"
      class="outline"
      [attr.aria-label]="what() ? label() + ': ' + what() : null"
      (click)="copy()"
    >
      <app-icon [icon]="icon" [size]="13" /> {{ label() }}
    </button>
    <span role="status" [class.error]="result() === 'failed'">{{ message() }}</span>
  `,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 8px;
    }
    span {
      color: var(--text-dim);
    }
    span.error {
      color: var(--danger);
    }
  `,
})
export class CopyButton {
  readonly text = input.required<string>();
  readonly label = input('Befehl kopieren');
  /** What is copied, for the accessible name („Befehl kopieren: Nmap“). */
  readonly what = input('');

  protected readonly icon = Copy;
  protected readonly result = signal<CopyResult | null>(null);
  protected readonly message = computed(() => {
    switch (this.result()) {
      case 'copied':
        return 'Kopiert';
      case 'failed':
        return 'Kopieren nicht möglich – Befehl markieren und mit der Tastatur kopieren';
      default:
        return '';
    }
  });

  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected async copy(): Promise<void> {
    const result = await copyText(this.text());
    this.result.set(result);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.result.set(null), result === 'copied' ? 2500 : 6000);
  }
}
