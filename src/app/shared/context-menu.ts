import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

export interface ContextMenuItem<T extends string = string> {
  readonly id: T;
  readonly label: string;
  /** The shortcut that does the same, shown on the right (`⌘C`). */
  readonly shortcut?: string;
  readonly disabled?: boolean;
}

/** Space kept to the edges of the window. */
const MARGIN = 4;

/**
 * A context menu at a point of the window: a list of menu items, arrows move, Enter chooses,
 * Escape, Tab or a click elsewhere close it. The focus goes back to where it was.
 */
@Component({
  selector: 'app-context-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="backdrop"
      tabindex="-1"
      (click)="closed.emit()"
      (keydown.escape)="closed.emit()"
      (contextmenu)="$event.preventDefault(); closed.emit()"
    ></div>
    <div
      #menu
      class="menu"
      role="menu"
      tabindex="-1"
      [attr.aria-label]="label()"
      [style.left.px]="left()"
      [style.top.px]="top()"
      [style.visibility]="placed() ? 'visible' : 'hidden'"
      (keydown)="onKey($event)"
    >
      @for (item of items(); track item.id) {
        <button
          type="button"
          role="menuitem"
          tabindex="-1"
          [disabled]="item.disabled ?? false"
          (click)="choose.emit(item.id)"
        >
          <span class="label">{{ item.label }}</span>
          @if (item.shortcut) {
            <kbd>{{ item.shortcut }}</kbd>
          }
        </button>
      }
    </div>
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 30;
    }
    .menu {
      position: fixed;
      z-index: 31;
      display: grid;
      min-width: 220px;
      padding: 4px;
      background: var(--bg-raised);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 8px 28px rgb(0 0 0 / 30%);
    }
    button {
      display: flex;
      align-items: center;
      gap: 16px;
      padding: 5px 10px;
      font-size: 13px;
      text-align: left;
      border-radius: 4px;
    }
    button:hover:not(:disabled),
    button:focus-visible {
      background: var(--bg-hover);
    }
    button:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
    .label {
      flex: 1;
      white-space: nowrap;
    }
    kbd {
      color: var(--text-dim);
      font-family: inherit;
    }
  `,
})
export class ContextMenu<T extends string = string> {
  readonly items = input.required<readonly ContextMenuItem<T>[]>();
  /** Where it was opened, in window coordinates. */
  readonly x = input.required<number>();
  readonly y = input.required<number>();
  readonly label = input('');

  readonly choose = output<T>();
  readonly closed = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Moved inside the window once its size is known. */
  protected readonly left = signal(0);
  protected readonly top = signal(0);
  protected readonly placed = signal(false);

  constructor() {
    const before = document.activeElement as HTMLElement | null;
    afterNextRender(() => {
      const menu = this.host.nativeElement.querySelector<HTMLElement>('.menu');
      const box = menu?.getBoundingClientRect();
      const width = box?.width ?? 0;
      const height = box?.height ?? 0;
      this.left.set(Math.max(MARGIN, Math.min(this.x(), window.innerWidth - width - MARGIN)));
      this.top.set(Math.max(MARGIN, Math.min(this.y(), window.innerHeight - height - MARGIN)));
      this.placed.set(true);
      this.buttons()[0]?.focus();
    });
    inject(DestroyRef).onDestroy(() => {
      if (before?.isConnected) before.focus();
    });
  }

  private buttons(): HTMLButtonElement[] {
    return [
      ...this.host.nativeElement.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    ];
  }

  protected onKey(event: KeyboardEvent): void {
    const buttons = this.buttons();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    switch (event.key) {
      case 'Escape':
      case 'Tab':
        this.closed.emit();
        break;
      case 'ArrowDown':
        next = (index + 1) % buttons.length;
        break;
      case 'ArrowUp':
        next = (index - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = buttons.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next >= 0) buttons[next]?.focus();
  }
}
