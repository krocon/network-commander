import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Construction } from 'lucide';
import { navItem } from '../../core/navigation/nav-items';
import { ToolsStore } from '../../core/state/tools.store';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';

/**
 * The page of a module that is not implemented yet. It says so plainly, names the phase that
 * delivers it and shows whether the tools it will need are installed. No controls that do nothing.
 */
@Component({
  selector: 'app-module-status-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink, StatusBadge],
  host: { class: 'page' },
  template: `
    @if (item(); as module) {
      <header>
        <app-icon [icon]="module.icon" [size]="20" />
        <h1>{{ module.label }}</h1>
      </header>
      <section class="card status" role="status">
        <app-icon [icon]="construction" [size]="28" />
        <div>
          <h2>Noch nicht umgesetzt – geplant für Phase {{ module.phase }}</h2>
          <p>{{ module.summary }}</p>
          <p class="dim">
            Dieses Modul hat noch keine Funktion. Es zeigt keine Daten an, auch keine Beispieldaten.
          </p>
        </div>
      </section>
      @if (module.tools.length > 0 || module.zabbix) {
        <section class="card" aria-label="Voraussetzungen">
          <h2>Voraussetzungen</h2>
          <ul>
            @for (id of module.tools; track id) {
              <li>
                @if (tools.tool(id); as tool) {
                  <app-status-badge [kind]="tool.available ? 'online' : 'offline'">
                    {{ tool.name }}
                    {{ tool.available ? (tool.version ?? '') + ' ist installiert' : 'fehlt' }}
                  </app-status-badge>
                } @else {
                  <app-status-badge kind="unknown">{{ id }}: noch nicht geprüft</app-status-badge>
                }
              </li>
            }
            @if (module.zabbix) {
              <li>
                <app-status-badge kind="unknown">
                  Zabbix-Server: Verbindung wird in Phase 5 eingerichtet
                </app-status-badge>
              </li>
            }
          </ul>
          <a routerLink="/integrations">Tools & Integrations öffnen</a>
        </section>
      }
    }
  `,
  styles: `
    .status {
      display: flex;
      gap: 16px;
      align-items: flex-start;
      margin-bottom: 14px;
      color: var(--text);
    }
    .status app-icon {
      color: var(--warn);
    }
    .status h2 {
      font-size: 14px;
      text-transform: none;
      letter-spacing: 0;
      color: var(--text);
      margin-bottom: 6px;
    }
    p {
      margin: 4px 0 0;
      max-width: 70ch;
    }
    ul {
      margin: 0 0 10px;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 6px;
    }
    a {
      color: var(--accent);
    }
  `,
})
export class ModuleStatusPage {
  /** Route data: the id of the navigation entry. */
  readonly module = input.required<string>();

  protected readonly tools = inject(ToolsStore);
  protected readonly construction = Construction;
  protected readonly item = computed(() => navItem(this.module()));
}
