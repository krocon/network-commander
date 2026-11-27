import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { PanelLeftClose, PanelLeftOpen } from 'lucide';
import { ActionService } from '../core/actions/action.service';
import { NAV_ITEMS } from '../core/navigation/nav-items';
import { SettingsService } from '../core/settings/settings.service';
import { Icon } from '../shared/icon';

/** The main navigation on the left; collapsed it shows icons only. */
@Component({
  selector: 'app-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, Icon],
  host: { '[class.collapsed]': 'collapsed()' },
  template: `
    <div class="brand">
      <img src="favicon.png" alt="" width="22" height="22" />
      @if (!collapsed()) {
        <span>Network Commander</span>
      }
    </div>
    <nav aria-label="Hauptnavigation">
      @for (item of items; track item.id) {
        <a
          [routerLink]="['/', item.path]"
          routerLinkActive="active"
          ariaCurrentWhenActive="page"
          [title]="actions.hint(item.action)"
          [attr.aria-label]="collapsed() ? item.label : null"
        >
          <app-icon [icon]="item.icon" [size]="18" />
          @if (!collapsed()) {
            <span class="label">{{ item.label }}</span>
            @if (!item.ready) {
              <span class="phase" title="Noch nicht umgesetzt">Phase {{ item.phase }}</span>
            }
          }
        </a>
      }
    </nav>
    <button
      type="button"
      class="toggle"
      [attr.aria-expanded]="!collapsed()"
      [title]="actions.hint('TOGGLE_SIDEBAR')"
      (click)="actions.run('TOGGLE_SIDEBAR')"
    >
      <app-icon [icon]="collapsed() ? open : close" />
      @if (!collapsed()) {
        <span>Einklappen</span>
      }
    </button>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      width: 244px;
      background: var(--bg-panel);
      border-right: 1px solid var(--border);
      min-height: 0;
    }
    :host(.collapsed) {
      width: 52px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 9px;
      height: 44px;
      padding: 0 15px;
      font-weight: 600;
      white-space: nowrap;
      border-bottom: 1px solid var(--border);
    }
    nav {
      flex: 1;
      overflow-y: auto;
      padding: 8px 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    a {
      display: flex;
      align-items: center;
      gap: 10px;
      height: 32px;
      padding: 0 10px;
      border-radius: var(--radius);
      color: var(--text-dim);
      text-decoration: none;
      white-space: nowrap;
    }
    a:hover {
      background: var(--bg-hover);
      color: var(--text);
    }
    a.active {
      background: var(--row-selected);
      color: var(--text);
      box-shadow: inset 2px 0 0 var(--accent);
    }
    .label {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .phase {
      font-size: 10px;
      padding: 0 5px;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text-dim);
    }
    .toggle {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 6px;
      height: 30px;
      padding: 0 10px;
      color: var(--text-dim);
    }
  `,
})
export class Sidebar {
  protected readonly actions = inject(ActionService);
  private readonly settings = inject(SettingsService);

  protected readonly items = NAV_ITEMS;
  protected readonly open = PanelLeftOpen;
  protected readonly close = PanelLeftClose;
  protected readonly collapsed = computed(() => this.settings.settings().sidebarCollapsed);
}
