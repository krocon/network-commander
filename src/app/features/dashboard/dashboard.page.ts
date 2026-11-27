import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Activity, ArrowRight, Bell, Gauge, IconNode, Network, Radar } from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { Severity } from '../../core/models/models';
import { NAV_ITEMS, NavItem } from '../../core/navigation/nav-items';
import { EventsStore } from '../../core/state/events.store';
import { ProcessStore } from '../../core/state/process.store';
import { SystemStore } from '../../core/state/system.store';
import { ToolsStore } from '../../core/state/tools.store';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge, StatusKind } from '../../shared/status-badge';
import { toolKind, toolState } from '../integrations/integrations-logic';

interface QuickAction {
  readonly label: string;
  readonly icon: IconNode;
  /** The module the action belongs to; `null` = the notification centre. */
  readonly module: NavItem | null;
}

const SEVERITY: Readonly<Record<Severity, StatusKind>> = {
  info: 'unknown',
  success: 'online',
  warning: 'warning',
  error: 'offline',
};

function module(id: string): NavItem | null {
  return NAV_ITEMS.find((item) => item.id === id) ?? null;
}

/**
 * The start page. In phase 1 it shows what exists: the tools, the processes, the events and what
 * each module will do. Figures about devices, ports and traffic appear with the modules that
 * measure them; nothing here is made up.
 */
@Component({
  selector: 'app-dashboard-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink, StatusBadge],
  host: { class: 'page' },
  template: `
    <header>
      <h1>Dashboard</h1>
      <span class="grow"></span>
    </header>

    @if (!system.backendAvailable) {
      <p class="card notice" role="status">
        Die Oberfläche läuft ohne Desktop-Backend (im Browser). Werkzeuge, Prozesse und die
        Datenbank sind nur in der Tauri-App erreichbar: <code class="mono">pnpm tauri:dev</code>
      </p>
    }

    <section class="tiles" aria-label="Werkzeuge">
      @for (tool of tools.tools(); track tool.id) {
        <a class="card tile" routerLink="/integrations">
          <h2>{{ tool.name }}</h2>
          <strong>{{ tool.version ?? '–' }}</strong>
          <app-status-badge [kind]="kind(tool)">{{ state(tool) }}</app-status-badge>
        </a>
      } @empty {
        <p class="card dim">
          {{ tools.busy() ? 'Werkzeuge werden geprüft …' : 'Werkzeuge noch nicht geprüft.' }}
        </p>
      }
      <a class="card tile" routerLink="/integrations">
        <h2>Zabbix API</h2>
        <strong>–</strong>
        <app-status-badge kind="unknown">Phase 5</app-status-badge>
      </a>
    </section>

    <div class="columns">
      <section class="card" aria-label="Schnellzugriff">
        <h2>Quick Actions</h2>
        <ul class="actions">
          @for (action of quick; track action.label) {
            <li>
              <button type="button" class="outline" (click)="run(action)">
                <app-icon [icon]="action.icon" />
                <span>{{ action.label }}</span>
                @if (action.module && !action.module.ready) {
                  <span class="phase">Phase {{ action.module.phase }}</span>
                }
                <app-icon [icon]="arrow" [size]="14" />
              </button>
            </li>
          }
        </ul>
        <p class="dim">
          Aktionen für Module, die noch nicht umgesetzt sind, öffnen deren Statusseite.
        </p>
      </section>

      <section class="card" aria-label="Prozesse">
        <h2>Prozesse</h2>
        <p class="figure">
          <strong>{{ processes.running().length }}</strong> laufend
          <span class="dim">· {{ processes.processes().length }} in der Liste</span>
        </p>
        <button type="button" class="outline" (click)="actions.run('TOGGLE_PROCESSES')">
          Prozesse anzeigen ({{ actions.shortcut('TOGGLE_PROCESSES') }})
        </button>
      </section>

      <section class="card feed" aria-label="Aktivität">
        <h2>Activity Feed</h2>
        @if (recent().length === 0) {
          <p class="dim">Noch keine Ereignisse.</p>
        } @else {
          <ul>
            @for (event of recent(); track event.id) {
              <li>
                <app-status-badge [kind]="severity[event.severity]">{{
                  event.title
                }}</app-status-badge>
                <span class="dim">{{ time(event.createdAt) }}</span>
              </li>
            }
          </ul>
        }
      </section>
    </div>

    <section class="card" aria-label="Module">
      <h2>Module</h2>
      <ul class="modules">
        @for (item of modules; track item.id) {
          <li>
            <a [routerLink]="['/', item.path]">
              <app-icon [icon]="item.icon" />
              <span class="name">{{ item.label }}</span>
            </a>
            <span class="dim">{{ item.summary }}</span>
            <app-status-badge [kind]="item.ready ? 'online' : 'unknown'">
              {{ item.ready ? 'verfügbar' : 'Phase ' + item.phase }}
            </app-status-badge>
          </li>
        }
      </ul>
    </section>
  `,
  styles: `
    .notice {
      margin: 0 0 14px;
      border-color: var(--warn);
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
      gap: 12px;
      margin-bottom: 14px;
    }
    .tile {
      display: grid;
      gap: 4px;
      color: inherit;
      text-decoration: none;
    }
    .tile:hover {
      background: var(--bg-hover);
    }
    .tile h2 {
      margin: 0;
    }
    .tile strong {
      font-size: 22px;
      font-weight: 600;
    }
    .columns {
      display: grid;
      grid-template-columns: 1fr 1fr 1.4fr;
      gap: 12px;
      margin-bottom: 14px;
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .actions {
      display: grid;
      gap: 6px;
    }
    .actions button {
      display: flex;
      align-items: center;
      gap: 9px;
      width: 100%;
      height: 32px;
      text-align: left;
    }
    .actions button span:first-of-type {
      flex: 1;
    }
    .phase {
      font-size: 10px;
      padding: 0 5px;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text-dim);
    }
    p {
      margin: 10px 0 0;
    }
    .figure {
      margin: 0 0 12px;
    }
    .figure strong {
      font-size: 28px;
      font-weight: 600;
    }
    .feed li {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 5px 0;
      border-bottom: 1px solid var(--border);
    }
    .feed li:last-child {
      border-bottom: 0;
    }
    .modules li {
      display: grid;
      grid-template-columns: 210px 1fr auto;
      align-items: center;
      gap: 12px;
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
    }
    .modules li:last-child {
      border-bottom: 0;
    }
    .modules a {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      color: var(--text);
      text-decoration: none;
    }
    .modules a:hover .name {
      text-decoration: underline;
    }
  `,
})
export class DashboardPage {
  protected readonly tools = inject(ToolsStore);
  protected readonly processes = inject(ProcessStore);
  protected readonly system = inject(SystemStore);
  protected readonly actions = inject(ActionService);
  private readonly events = inject(EventsStore);
  private readonly router = inject(Router);

  protected readonly arrow = ArrowRight;
  protected readonly kind = toolKind;
  protected readonly state = toolState;
  protected readonly time = formatDateTime;
  protected readonly severity = SEVERITY;
  protected readonly modules = NAV_ITEMS.filter((item) => item.id !== 'dashboard');
  protected readonly quick: readonly QuickAction[] = [
    { label: 'Start Packet Capture', icon: Activity, module: module('packet-analyzer') },
    { label: 'Scan Network', icon: Radar, module: module('network-scanner') },
    { label: 'Run Speed Test', icon: Gauge, module: module('speed-test') },
    { label: 'Open Network Topology', icon: Network, module: module('network-topology') },
    { label: 'View Alerts', icon: Bell, module: null },
  ];
  protected readonly recent = computed(() => this.events.events().slice(0, 8));

  protected run(action: QuickAction): void {
    if (action.module) void this.router.navigate(['/', action.module.path]);
    else this.actions.run('TOGGLE_NOTIFICATIONS');
  }
}
