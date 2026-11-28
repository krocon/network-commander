import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { describeError } from '../../core/errors/app-error';
import { StatusBadge } from '../../shared/status-badge';
import { MonitoringAlerts } from './monitoring-alerts';
import { MonitoringCharts } from './monitoring-charts';
import { MonitoringDashboard } from './monitoring-dashboard';
import { MonitoringDiscovery } from './monitoring-discovery';
import { MonitoringHosts } from './monitoring-hosts';
import { serverStatusKind, serverStatusText } from './monitoring-logic';
import { MonitoringStore } from './monitoring.store';

type Tab = 'dashboard' | 'hosts' | 'discovery' | 'charts' | 'alerts';

/** Network Monitoring: one Zabbix server at a time, its dashboard, hosts, discovery, charts and alerts. */
@Component({
  selector: 'app-monitoring-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MonitoringAlerts,
    MonitoringCharts,
    MonitoringDashboard,
    MonitoringDiscovery,
    MonitoringHosts,
    RouterLink,
    StatusBadge,
  ],
  host: { class: 'page' },
  template: `
    <header>
      <h1>Network Monitoring</h1>
      @if (store.servers().length > 1) {
        <select aria-label="Zabbix-Server" (change)="store.choose(+$any($event.target).value)">
          @for (s of store.servers(); track s.id) {
            <option [value]="s.id" [selected]="s.id === store.serverId()">{{ s.name }}</option>
          }
        </select>
      }
      @if (store.server(); as s) {
        <app-status-badge [kind]="kind(s.lastStatus)"
          >{{ s.name }}: {{ text(s)
          }}{{ s.lastVersion ? ' · Zabbix ' + s.lastVersion : '' }}</app-status-badge
        >
      }
      <span class="grow"></span>
      @if (store.server()) {
        <div class="tabs" role="tablist" aria-label="Bereiche">
          @for (t of tabs; track t.id) {
            <button
              type="button"
              role="tab"
              [attr.aria-selected]="tab() === t.id"
              [attr.aria-pressed]="tab() === t.id"
              (click)="tab.set(t.id)"
            >
              {{ t.label }}
            </button>
          }
        </div>
      }
    </header>
    @if (store.loaded() && store.servers().length === 0) {
      <section class="card start" role="status">
        <h2>Kein Zabbix-Server eingerichtet</h2>
        <p>
          Network Monitoring liest Hosts, Messwerte und Probleme aus einem bestehenden Zabbix-Server
          über dessen JSON-RPC-API.
        </p>
        <a routerLink="/integrations">Zabbix-Server in Tools &amp; Integrations einrichten</a>
      </section>
    }
    @if (store.error(); as e) {
      <p class="card error" role="alert">{{ describe(e) }}</p>
    }
    @if (store.server()) {
      @switch (tab()) {
        @case ('dashboard') {
          <app-monitoring-dashboard />
        }
        @case ('hosts') {
          <app-monitoring-hosts />
        }
        @case ('discovery') {
          <app-monitoring-discovery />
        }
        @case ('charts') {
          <app-monitoring-charts />
        }
        @case ('alerts') {
          <app-monitoring-alerts />
        }
      }
    }
  `,
  styles: `
    .tabs {
      display: flex;
      gap: 2px;
    }
    .start p {
      margin: 4px 0 8px;
    }
    .error {
      color: var(--danger);
      border-color: var(--danger);
      margin: 0 0 10px;
    }
  `,
})
export class MonitoringPage {
  protected readonly store = inject(MonitoringStore);
  protected readonly kind = serverStatusKind;
  protected readonly text = serverStatusText;
  protected readonly describe = describeError;
  protected readonly tabs: readonly { id: Tab; label: string }[] = [
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'hosts', label: 'Hosts & Geräte' },
    { id: 'discovery', label: 'Discovery & Gruppen' },
    { id: 'charts', label: 'Charts' },
    { id: 'alerts', label: 'Alerts & Probleme' },
  ];
  protected readonly tab = signal<Tab>('dashboard');

  constructor() {
    // `?server=1&host=10084` (from the topology) shows that host
    const route = inject(ActivatedRoute);
    const destroy = inject(DestroyRef);
    void this.store.init().then(() => {
      const sub = route.queryParamMap.subscribe(async (params) => {
        const server = Number(params.get('server'));
        const host = params.get('host');
        const tab = params.get('tab');
        if (this.tabs.some((t) => t.id === tab)) this.tab.set(tab as Tab);
        if (!Number.isInteger(server) || server <= 0 || !host) return;
        if (this.store.serverId() !== server) this.store.choose(server);
        this.tab.set('hosts');
        if (this.store.hosts().length === 0) await this.store.loadHosts();
        await this.store.selectHost(host);
      });
      destroy.onDestroy(() => sub.unsubscribe());
    });
  }
}
