import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { CircleAlert, CircleCheck, Filter, X } from 'lucide';
import { FilterFieldSuggestion } from '../../core/models/capture.models';
import { Icon } from '../../shared/icon';
import { CaptureStore } from './capture.store';
import { EXAMPLES, OPERATORS, completable, replaceToken, tokenAt } from './display-filter-logic';

interface Suggestion {
  readonly value: string;
  readonly label: string;
  /** Replaces the word at the cursor (`true`) or the whole filter. */
  readonly word: boolean;
}

/**
 * The TShark display filter: checked while typing (debounced, the newest answer wins), field names
 * of the installed TShark as suggestions, operators, examples and the last 20 filters.
 */
@Component({
  selector: 'app-display-filter-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <form
      class="bar"
      role="search"
      aria-label="Display-Filter"
      (submit)="$event.preventDefault(); apply()"
    >
      <app-icon [icon]="icons.filter" [size]="14" />
      <div class="field">
        <input
          #input
          type="text"
          class="mono"
          spellcheck="false"
          autocomplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-controls="filter-suggestions"
          placeholder="Display-Filter, z. B. tcp.port == 443 && ip.addr == 10.0.0.1"
          [attr.aria-expanded]="open()"
          [attr.aria-activedescendant]="
            open() && active() >= 0 ? 'filter-option-' + active() : null
          "
          [attr.aria-invalid]="state() === 'invalid'"
          aria-describedby="filter-status"
          [class.invalid]="state() === 'invalid'"
          [value]="text()"
          (input)="onInput()"
          (keydown)="onKey($event)"
          (focus)="onFocus()"
          (blur)="close()"
        />
        @if (open()) {
          <ul id="filter-suggestions" class="suggestions" role="listbox" aria-label="Vorschläge">
            @for (s of suggestions(); track s.value + $index) {
              <li
                [id]="'filter-option-' + $index"
                role="option"
                [attr.aria-selected]="active() === $index"
                [class.active]="active() === $index"
                (mousedown)="$event.preventDefault(); take(s)"
              >
                <span class="mono">{{ s.value }}</span>
                <span class="dim">{{ s.label }}</span>
              </li>
            }
          </ul>
        }
      </div>
      <button
        type="submit"
        class="primary"
        [disabled]="store.filterBusy() || state() === 'invalid' || store.activeId() === null"
      >
        {{ store.filterBusy() ? 'Filtert …' : 'Anwenden' }}
      </button>
      @if (store.displayFilter()) {
        <button type="button" class="outline" (click)="clear()">
          <app-icon [icon]="icons.clear" [size]="13" /> Filter aufheben
        </button>
      }
    </form>
    <div class="status" id="filter-status" role="status">
      @switch (state()) {
        @case ('valid') {
          <span class="ok"><app-icon [icon]="icons.ok" [size]="13" /> gültig</span>
        }
        @case ('invalid') {
          <span class="bad"
            ><app-icon [icon]="icons.bad" [size]="13" /> ungültig: {{ error() }}</span
          >
        }
        @case ('checking') {
          <span class="dim">wird geprüft …</span>
        }
      }
      @if (store.filterError(); as e) {
        <span class="bad"><app-icon [icon]="icons.bad" [size]="13" /> {{ e }}</span>
      }
      @if (store.active()?.running && store.displayFilter()) {
        <span class="dim"
          >Der Filter gilt für die Pakete bis zum Anwenden; erneut anwenden zieht neue nach.</span
        >
      }
      <span class="grow"></span>
      @for (ex of quick; track ex.filter) {
        <button type="button" class="chip" (click)="setAndApply(ex.filter)">{{ ex.label }}</button>
      }
    </div>
  `,
  styles: `
    .bar {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .field {
      flex: 1;
      position: relative;
    }
    .field input {
      width: 100%;
    }
    .suggestions {
      position: absolute;
      z-index: 22;
      top: 100%;
      left: 0;
      right: 0;
      margin: 2px 0 0;
      padding: 2px;
      list-style: none;
      max-height: 280px;
      overflow: auto;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: 0 6px 24px rgb(0 0 0 / 30%);
    }
    .suggestions li {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 3px 8px;
      cursor: pointer;
    }
    .suggestions li.active {
      background: var(--row-selected);
    }
    .status {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 24px;
      flex-wrap: wrap;
      font-size: 12px;
    }
    .ok,
    .bad {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .ok {
      color: var(--ok);
    }
    .bad {
      color: var(--danger);
    }
    .grow {
      flex: 1;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 0 8px;
    }
  `,
})
export class DisplayFilterBar {
  protected readonly store = inject(CaptureStore);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');

  protected readonly icons = { filter: Filter, clear: X, ok: CircleCheck, bad: CircleAlert };
  protected readonly quick = EXAMPLES.slice(0, 7);
  protected readonly text = signal('');
  protected readonly state = signal<'empty' | 'checking' | 'valid' | 'invalid'>('empty');
  protected readonly error = signal<string | null>(null);
  protected readonly suggestions = signal<Suggestion[]>([]);
  protected readonly active = signal(-1);
  protected readonly focused = signal(false);
  protected readonly open = computed(() => this.focused() && this.suggestions().length > 0);
  private checkSeq = 0;
  private suggestSeq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // another capture: the field shows its filter
    effect(() => {
      this.store.activeId();
      untracked(() => {
        this.text.set(this.store.displayFilter());
        this.state.set('empty');
      });
    });
  }

  /** Puts a filter in from outside (context menus) and applies it. */
  setAndApply(filter: string): void {
    this.text.set(filter);
    this.input().nativeElement.value = filter;
    void this.check(filter);
    void this.apply();
  }

  protected onFocus(): void {
    this.focused.set(true);
    void this.suggest();
  }

  protected close(): void {
    this.focused.set(false);
    this.active.set(-1);
  }

  protected onInput(): void {
    const value = this.input().nativeElement.value;
    this.text.set(value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.check(value), 200);
    void this.suggest();
  }

  private async check(value: string): Promise<void> {
    const seq = ++this.checkSeq;
    if (!value.trim()) {
      this.state.set('empty');
      return;
    }
    this.state.set('checking');
    const result = await this.store.validateFilter(value);
    if (seq !== this.checkSeq) return;
    this.state.set(result.valid ? 'valid' : 'invalid');
    this.error.set(result.error);
  }

  private async suggest(): Promise<void> {
    const seq = ++this.suggestSeq;
    const el = this.input().nativeElement;
    const value = el.value;
    if (!value.trim()) {
      const history = this.store
        .filterHistory()
        .map((h) => ({ value: h, label: 'zuletzt', word: false }));
      const examples = EXAMPLES.map((e) => ({ value: e.filter, label: e.label, word: false }));
      this.suggestions.set([...history, ...examples]);
      this.active.set(-1);
      return;
    }
    const token = tokenAt(value, el.selectionStart ?? value.length);
    let list: Suggestion[] = [];
    if (completable(token.word) && token.word.length >= 2) {
      const fields: FilterFieldSuggestion[] = await this.store.suggestFields(
        token.word.toLowerCase(),
      );
      if (seq !== this.suggestSeq) return;
      list = fields
        .filter((f) => f.name !== token.word)
        .map((f) => ({ value: f.name, label: f.label, word: true }));
    } else if (
      token.word === '' &&
      /\S\s$/.test(value.slice(0, el.selectionStart ?? value.length))
    ) {
      list = OPERATORS.map((op) => ({ value: op, label: 'Operator', word: true }));
    }
    this.suggestions.set(list);
    this.active.set(-1);
  }

  protected take(s: Suggestion): void {
    const el = this.input().nativeElement;
    let next: { text: string; cursor: number };
    if (s.word)
      next = replaceToken(
        el.value,
        tokenAt(el.value, el.selectionStart ?? el.value.length),
        s.value,
      );
    else next = { text: s.value, cursor: s.value.length };
    el.value = next.text;
    el.setSelectionRange(next.cursor, next.cursor);
    this.text.set(next.text);
    this.suggestions.set([]);
    void this.check(next.text);
  }

  protected onKey(event: KeyboardEvent): void {
    const list = this.suggestions();
    if (this.open() && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.active.set((this.active() + step + list.length) % list.length);
    } else if (
      this.open() &&
      this.active() >= 0 &&
      (event.key === 'Enter' || event.key === 'Tab')
    ) {
      event.preventDefault();
      this.take(list[this.active()]);
    } else if (event.key === 'Escape' && this.open()) {
      event.preventDefault();
      this.suggestions.set([]);
    }
  }

  protected async apply(): Promise<void> {
    this.suggestions.set([]);
    await this.store.applyFilter(this.input().nativeElement.value);
  }

  protected async clear(): Promise<void> {
    this.input().nativeElement.value = '';
    this.text.set('');
    this.state.set('empty');
    await this.store.applyFilter('');
  }
}
