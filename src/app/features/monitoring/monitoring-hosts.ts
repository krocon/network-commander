import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { X } from 'lucide';
import { DataColumn, DataTable } from '../../shared/data-table';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import {
  ALL_HOSTS,
  DEVICE_LABEL,
  HostFilter,
  HostRow,
  availabilityKind,
  availabilityText,
  distinct,
  filterHosts,
  formatMetric,
  hostRows,
} from './monitoring-logic';
import { MonitoringStore } from './monitoring.store';

/** Hosts and devices of the Zabbix server with filters and a detail panel. */
@Component({
  selector: 'app-monitoring-hosts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, Icon, StatusBadge],
  template: `
    <div class="main">
      <div class="filters" role="group" aria-label="Hosts filtern">
        <label
          ><span class="dim">Gerätetyp</span>
          <select (change)="set({ deviceType: $any($event.target).value })">
            <option value="">alle</option>
            @for (t of deviceTypes; track t[0]) {
              <option [value]="t[0]">{{ t[1] }}</option>
            }
          </select>
        </label>
        <label
          ><span class="dim">Hostgruppe</span>
          <select (change)="set({ group: $any($event.target).value })">
            <option value="">alle</option>
            @for (g of groups(); track g) {
              <option [value]="g">{{ g }}</option>
            }
          </select>
        </label>
        <label
          ><span class="dim">Segment</span>
          <select (change)="set({ segment: $any($event.target).value })">
            <option value="">alle</option>
            @for (s of segments(); track s) {
              <option [value]="s">{{ s }}</option>
            }
          </select>
        </label>
        <label
          ><span class="dim">Verfügbarkeit</span>
          <select (change)="set({ availability: $any($event.target).value })">
            <option value="">alle</option>
            <option value="available">verfügbar</option>
            <option value="unavailable">nicht verfügbar</option>
            <option value="unknown">unbekannt</option>
          </select>
        </label>
        <span class="grow"></span>
        <button
          type="button"
          class="outline"
          [disabled]="store.hostsLoading()"
          (click)="store.loadHosts()"
        >
          {{ store.hostsLoading() ? 'Lädt …' : 'Neu laden' }}
        </button>
      </div>
      <app-data-table
        class="table"
        label="Zabbix-Hosts"
        [toolbar]="true"
        [rows]="rows()"
        [columns]="columns"
        (rowClicked)="store.selectHost($event.hostId)"
      />
    </div>
    @if (store.selectedHost(); as h) {
      <section class="detail" [attr.aria-label]="'Host ' + h.name">
        <header>
          <h2>{{ h.name }}</h2>
          <app-status-badge [kind]="kind(h.available)">{{ text(h.available) }}</app-status-badge>
          <span class="grow"></span>
          <button type="button" aria-label="Details schließen" (click)="store.selectHost(null)">
            <app-icon [icon]="close" [size]="14" />
          </button>
        </header>
        <div class="body">
          <h3>Aktuelle Werte</h3>
          @if (store.metrics(); as m) {
            <dl class="metrics">
              @for (x of m.metrics; track x.key) {
                <div [title]="x.itemKey ?? 'kein passendes Item'">
                  <dt>{{ x.label }}</dt>
                  <dd>{{ format(x) }}</dd>
                </div>
              }
            </dl>
          } @else {
            <p class="dim">Werte werden geladen …</p>
          }
          <h3>Interfaces</h3>
          <ul class="ifaces">
            @for (i of h.interfaces; track i.interfaceId) {
              <li>
                <app-status-badge [kind]="kind(i.available)"
                  >{{ i.kind.toUpperCase() }}{{ i.main ? ' (Haupt)' : '' }}</app-status-badge
                >
                <span class="mono">{{ i.ip ?? i.dns }}:{{ i.port }}</span>
                @if (i.snmp; as s) {
                  <span class="dim"
                    >SNMP {{ s.version
                    }}{{ s.communityMasked ? ' · Community ' + s.communityMasked : ''
                    }}{{ s.securityLevel ? ' · ' + s.securityLevel : ''
                    }}{{ s.authProtocol ? ' · ' + s.authProtocol : ''
                    }}{{ s.privProtocol ? '/' + s.privProtocol : ''
                    }}{{ s.securityName ? ' · ' + s.securityName : '' }}</span
                  >
                }
                @if (i.error) {
                  <span class="error">{{ i.error }}</span>
                }
              </li>
            }
          </ul>
          <h3>Templates</h3>
          <p>{{ h.templates.join(', ') || '–' }}</p>
          <h3>Gruppen</h3>
          <p>{{ h.groups.join(', ') || '–' }}</p>
          @if (store.metrics(); as m) {
            <details>
              <summary>Alle Zabbix-Items ({{ m.items.length }})</summary>
              <table class="items">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Key</th>
                    <th scope="col">Wert</th>
                    <th scope="col">Zeit</th>
                  </tr>
                </thead>
                <tbody>
                  @for (it of m.items; track it.itemId) {
                    <tr>
                      <td>{{ it.name }}</td>
                      <td class="mono">{{ it.key }}</td>
                      <td>{{ it.value ?? '–' }} {{ it.units }}</td>
                      <td>{{ it.clock ? time(it.clock) : '–' }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            </details>
          }
        </div>
      </section>
    }
  `,
  styles: `
    :host {
      display: flex;
      min-height: 0;
      gap: 10px;
    }
    .main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .filters {
      display: flex;
      align-items: end;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 6px;
    }
    .filters label {
      display: grid;
      gap: 2px;
    }
    .grow {
      flex: 1;
    }
    .table {
      flex: 1;
      min-height: 300px;
    }
    .detail {
      width: 400px;
      flex: none;
      display: flex;
      flex-direction: column;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
      min-height: 0;
    }
    .detail header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
    }
    .detail h2 {
      font-size: 14px;
    }
    .body {
      overflow: auto;
      padding: 8px 10px;
    }
    h3 {
      font-size: 12px;
      margin: 10px 0 4px;
    }
    .metrics {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px 10px;
      margin: 0;
    }
    .metrics dt {
      color: var(--text-dim);
      font-size: 11px;
    }
    .metrics dd {
      margin: 0;
      font-weight: 600;
    }
    .ifaces {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .ifaces li {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .error {
      color: var(--danger);
    }
    .items {
      border-collapse: collapse;
      font-size: 12px;
    }
    .items td,
    .items th {
      text-align: left;
      padding: 2px 4px;
      border-bottom: 1px solid var(--border);
    }
  `,
})
export class MonitoringHosts {
  protected readonly store = inject(MonitoringStore);
  protected readonly close = X;
  protected readonly kind = availabilityKind;
  protected readonly text = availabilityText;
  protected readonly format = formatMetric;
  protected readonly time = formatDateTime;
  protected readonly deviceTypes = Object.entries(DEVICE_LABEL);
  protected readonly filter = signal<HostFilter>(ALL_HOSTS);
  protected readonly groups = computed(() => distinct(this.store.hosts().flatMap((h) => h.groups)));
  protected readonly segments = computed(() => distinct(this.store.hosts().map((h) => h.segment)));
  protected readonly rows = computed(() =>
    hostRows(filterHosts(this.store.hosts(), this.filter())),
  );
  protected readonly columns: readonly DataColumn<HostRow>[] = [
    { property: 'name', label: 'Host' },
    { property: 'status', label: 'Status', width: 120 },
    { property: 'ip', label: 'IP', width: 120 },
    { property: 'type', label: 'Gerätetyp', width: 130 },
    { property: 'snmp', label: 'SNMP', width: 130 },
    { property: 'groups', label: 'Gruppen', width: 160 },
    { property: 'templates', label: 'Templates', width: 180, hidden: true },
    { property: 'segment', label: 'Segment', width: 120, hidden: true },
  ];

  constructor() {
    effect(() => {
      this.store.serverId();
      untracked(() => void this.store.loadHosts());
    });
  }

  protected set(change: Partial<HostFilter>): void {
    this.filter.update((f) => ({ ...f, ...change }));
  }
}
