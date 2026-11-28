import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  OnDestroy,
} from '@angular/core';

/**
 * A modal question: title, text (projected), confirm and cancel. Focus goes to the dialog and back
 * to where it was when the dialog closes; Escape cancels, Tab stays inside.
 */
@Component({
  selector: 'app-confirm-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="backdrop" tabindex="-1" (click)="cancel()" (keydown.escape)="cancel()"></div>
    <div
      class="dialog card"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
      [attr.aria-labelledby]="id + '-title'"
      (keydown)="onKey($event)"
    >
      <h2 [id]="id + '-title'">{{ title() }}</h2>
      <div class="body"><ng-content /></div>
      <div class="actions">
        @if (showCancel()) {
          <button type="button" class="outline" (click)="cancel()">{{ cancelLabel() }}</button>
        }
        <button type="button" [class]="danger() ? 'danger' : 'primary'" (click)="confirmed.emit()">
          {{ confirmLabel() }}
        </button>
      </div>
    </div>
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 40;
      background: rgb(0 0 0 / 45%);
    }
    .dialog {
      position: fixed;
      z-index: 41;
      top: 18vh;
      left: 50%;
      transform: translateX(-50%);
      width: min(520px, calc(100vw - 40px));
      background: var(--bg-panel);
      box-shadow: 0 12px 40px rgb(0 0 0 / 40%);
    }
    .dialog h2 {
      font-size: 15px;
      text-transform: none;
      letter-spacing: 0;
      color: var(--text);
      margin-bottom: 10px;
    }
    .body {
      margin-bottom: 14px;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    button.danger {
      background: var(--danger);
      color: var(--accent-text);
    }
  `,
})
export class ConfirmDialog implements OnDestroy {
  readonly title = input.required<string>();
  readonly confirmLabel = input('Bestätigen');
  readonly cancelLabel = input('Abbrechen');
  readonly danger = input(false);
  /** `false`: one button only (a dialog that just closes). */
  readonly showCancel = input(true);
  readonly confirmed = output<void>();
  readonly cancelled = output<void>();

  private static next = 0;
  protected readonly id = `confirm-${ConfirmDialog.next++}`;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly before = document.activeElement as HTMLElement | null;

  constructor() {
    afterNextRender(() =>
      (this.host.querySelector<HTMLElement>('.body input') ?? this.buttons().at(-1))?.focus(),
    );
  }

  private buttons(): HTMLElement[] {
    return [...this.host.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')];
  }

  protected cancel(): void {
    this.cancelled.emit();
  }

  ngOnDestroy(): void {
    // the owner removed the dialog: focus goes back where it came from
    if (this.before?.isConnected) setTimeout(() => this.before?.focus());
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    } else if (event.key === 'Tab') {
      const items = this.buttons();
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey && at <= 0) {
        event.preventDefault();
        items.at(-1)?.focus();
      } else if (!event.shiftKey && at === items.length - 1) {
        event.preventDefault();
        items[0]?.focus();
      }
    }
  }
}
