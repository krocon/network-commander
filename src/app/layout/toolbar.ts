import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { Bell, Palette, RefreshCw, Search } from 'lucide';
import { ACTION_IDS, ActionId } from '../core/actions/action-catalog';
import { ActionService } from '../core/actions/action.service';
import { NAV_ITEMS } from '../core/navigation/nav-items';
import { EventsStore } from '../core/state/events.store';
import { ToolsStore } from '../core/state/tools.store';
import { UiStore } from '../core/state/ui.store';
import { Icon } from '../shared/icon';
import { StatusBadge, StatusKind } from '../shared/status-badge';
import { SearchEntry, moveIndex, searchEntries } from './search-logic';

/** The bar on top: global search, state of the tools, notifications, colour scheme. */
@Component({
  selector: 'app-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, StatusBadge],
  template: `
    <div class="search" role="search">
      <app-icon [icon]="icons.search" />
      <input
        #input
        type="search"
        role="combobox"
        aria-label="Suche nach Bereichen und Aktionen"
        aria-controls="search-results"
        aria-autocomplete="list"
        [attr.aria-expanded]="results().length > 0"
        [attr.aria-activedescendant]="active() >= 0 ? 'search-result-' + active() : null"
        [placeholder]="'Suchen … (' + actions.shortcut('OPEN_SEARCH') + ')'"
        [value]="query()"
        (input)="onInput(input.value)"
        (keydown)="onKey($event)"
        (blur)="close()"
      />
      @if (results().length > 0) {
        <ul id="search-results" role="listbox" aria-label="Treffer">
          @for (entry of results(); track entry.id; let i = $index) {
            <li
              role="option"
              [id]="'search-result-' + i"
              [class.active]="i === active()"
              [attr.aria-selected]="i === active()"
              (mousedown)="$event.preventDefault(); choose(entry)"
            >
              <span>{{ entry.label }}</span>
              <span class="dim">{{ entry.hint }}</span>
            </li>
          }
        </ul>
      }
    </div>
    <span class="grow"></span>
    <button
      type="button"
      class="tools"
      [title]="actions.hint('DETECT_TOOLS')"
      [disabled]="tools.busy()"
      (click)="actions.run('DETECT_TOOLS')"
    >
      <app-status-badge [kind]="toolsKind()">{{ toolsText() }}</app-status-badge>
      <app-icon [icon]="icons.refresh" [size]="14" />
    </button>
    <button
      type="button"
      [title]="actions.hint('COLOR_SCHEME')"
      aria-label="Farbschema wählen"
      (click)="actions.run('COLOR_SCHEME')"
    >
      <app-icon [icon]="icons.palette" />
    </button>
    <button
      type="button"
      class="bell"
      [title]="actions.hint('TOGGLE_NOTIFICATIONS')"
      [attr.aria-label]="
        events.unread() > 0
          ? 'Benachrichtigungen, ' + events.unread() + ' ungelesen'
          : 'Benachrichtigungen'
      "
      [attr.aria-pressed]="ui.notificationsOpen()"
      (click)="actions.run('TOGGLE_NOTIFICATIONS')"
    >
      <app-icon [icon]="icons.bell" />
      @if (events.unread() > 0) {
        <span class="count">{{ events.unread() > 99 ? '99+' : events.unread() }}</span>
      }
    </button>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 44px;
      padding: 0 12px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border);
    }
    .grow {
      flex: 1;
    }
    .search {
      position: relative;
      display: flex;
      align-items: center;
      width: min(420px, 40vw);
      color: var(--text-dim);
    }
    .search app-icon {
      position: absolute;
      left: 9px;
      pointer-events: none;
    }
    input {
      width: 100%;
      height: 28px;
      padding-left: 30px;
      color: var(--text);
    }
    ul {
      position: absolute;
      top: 32px;
      left: 0;
      right: 0;
      z-index: 20;
      margin: 0;
      padding: 4px;
      list-style: none;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: 0 8px 24px rgb(0 0 0 / 30%);
      color: var(--text);
    }
    li {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 5px 8px;
      border-radius: 4px;
      cursor: pointer;
    }
    li.active,
    li:hover {
      background: var(--row-selected);
    }
    button {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 28px;
    }
    .tools {
      border-color: var(--border);
    }
    .bell {
      position: relative;
    }
    .count {
      position: absolute;
      top: -3px;
      right: -3px;
      min-width: 15px;
      padding: 0 3px;
      border-radius: 8px;
      background: var(--accent);
      color: var(--accent-text);
      font-size: 10px;
      line-height: 15px;
    }
  `,
})
export class Toolbar {
  protected readonly actions = inject(ActionService);
  protected readonly tools = inject(ToolsStore);
  protected readonly events = inject(EventsStore);
  protected readonly ui = inject(UiStore);
  private readonly router = inject(Router);
  private readonly input = viewChild.required<ElementRef<HTMLInputElement>>('input');

  protected readonly icons = { search: Search, bell: Bell, palette: Palette, refresh: RefreshCw };
  protected readonly query = signal('');
  protected readonly active = signal(-1);

  private readonly entries: readonly SearchEntry[] = [
    ...NAV_ITEMS.map((item) => ({
      id: `nav:${item.path}`,
      label: item.label,
      keywords: `${item.summary} ${item.tools.join(' ')} ${item.zabbix ? 'zabbix' : ''}`,
      hint: item.ready ? 'Bereich' : `Bereich · Phase ${item.phase}`,
    })),
    ...ACTION_IDS.filter((id) => !id.startsWith('GO_') && id !== 'OPEN_SEARCH').map((id) => ({
      id: `action:${id}`,
      label: this.actions.label(id),
      keywords: 'aktion',
      hint: this.actions.shortcut(id),
    })),
  ];
  protected readonly results = computed(() => searchEntries(this.query(), this.entries));

  protected readonly toolsKind = computed<StatusKind>(() => {
    if (this.tools.busy()) return 'busy';
    if (!this.tools.detected()) return 'unknown';
    const found = this.tools.availableCount();
    return found === this.tools.tools().length ? 'online' : found === 0 ? 'offline' : 'warning';
  });
  protected readonly toolsText = computed(() => {
    if (this.tools.busy()) return 'Werkzeuge werden geprüft …';
    if (!this.tools.detected()) return 'Werkzeuge: unbekannt';
    return `${this.tools.availableCount()} von ${this.tools.tools().length} Werkzeugen`;
  });

  constructor() {
    effect(() => {
      if (this.ui.searchFocus() === 0) return;
      const input = this.input().nativeElement;
      input.focus();
      input.select();
    });
  }

  protected onInput(value: string): void {
    this.query.set(value);
    this.active.set(this.results().length > 0 ? 0 : -1);
  }

  protected onKey(event: KeyboardEvent): void {
    const count = this.results().length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.active.update((i) => moveIndex(i, event.key === 'ArrowDown' ? 1 : -1, count));
    } else if (event.key === 'Enter') {
      const entry = this.results()[this.active()];
      if (entry) this.choose(entry);
    } else if (event.key === 'Escape') {
      this.close();
      this.input().nativeElement.blur();
    }
  }

  protected choose(entry: SearchEntry): void {
    const [kind, value] = entry.id.split(':');
    this.close();
    this.input().nativeElement.blur();
    if (kind === 'nav') void this.router.navigate(['/', value]);
    else this.actions.run(value as ActionId);
  }

  protected close(): void {
    this.query.set('');
    this.active.set(-1);
  }
}
