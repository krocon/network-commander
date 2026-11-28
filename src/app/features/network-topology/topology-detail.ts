import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { X } from 'lucide';
import { TopologyDeviceType, TopologyEdge, TopologyNode } from '../../core/models/topology.models';
import { formatBitrate, formatDateTime, formatPercent } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import {
  DEVICE_LABELS,
  DEVICE_TYPES,
  STATUS_LABELS,
  TYPE_SOURCE_LABELS,
  edgeTitle,
  metricText,
  originOf,
} from './topology-logic';
import { TopologyStore } from './topology.store';

/** Right panel: all details of the chosen node or edge, with the direct actions. */
@Component({
  selector: 'app-topology-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, StatusBadge],
  template: `
    @if (store.selectedEdge(); as e) {
      <section [attr.aria-label]="'Verbindung ' + nameOf(e.source) + ' – ' + nameOf(e.target)">
        <header>
          <h2>Verbindung</h2>
          <span class="grow"></span>
          <button type="button" aria-label="Details schließen" (click)="store.selectEdge(null)">
            <app-icon [icon]="close" [size]="14" />
          </button>
        </header>
        <div class="body">
          <p>
            <button type="button" class="link" (click)="store.focus(e.source)">
              {{ nameOf(e.source) }}</button>↔
            <button type="button" class="link" (click)="store.focus(e.target)">
              {{ nameOf(e.target) }}
            </button>
          </p>
          <h3>{{ title(e) }}</h3>
          <ul>
            @for (d of e.details; track d) {
              <li>{{ d }}</li>
            }
          </ul>
          @if (e.label) {
            <p><span class="dim">Bezeichnung:</span> {{ e.label }}</p>
          }
          @if (e.notes) {
            <p class="notes">{{ e.notes }}</p>
          }
          @if (e.manualId !== null) {
            <button type="button" class="danger" (click)="store.deleteEdge(e.manualId!)">
              Verbindung löschen
            </button>
          }
        </div>
      </section>
    } @else if (store.selected(); as n) {
      <section [attr.aria-label]="'Gerät ' + n.label">
        <header>
          <h2>{{ n.label }}</h2>
          <app-status-badge [kind]="n.status">{{ statusText(n) }}</app-status-badge>
          <span class="grow"></span>
          <button type="button" aria-label="Details schließen" (click)="store.select(null)">
            <app-icon [icon]="close" [size]="14" />
          </button>
        </header>
        <div class="body">
          <p class="dim">
            {{ deviceLabels[n.deviceType] }}
            @if (typeSource(n)) {
              ({{ typeSource(n) }})
            }
            · Herkunft: {{ origin(n) }}
          </p>
          <dl class="fields">
            <dt>IP Address</dt>
            <dd class="mono">{{ ips(n) }}</dd>
            <dt>Hostname</dt>
            <dd>{{ n.hostname ?? '–' }}</dd>
            <dt>MAC Address</dt>
            <dd class="mono">{{ n.mac ?? '–' }}</dd>
            <dt>Vendor</dt>
            <dd>{{ n.vendor ?? '–' }}</dd>
            <dt>Operating System</dt>
            <dd>{{ n.os ?? '–' }}</dd>
            <dt>Open Ports</dt>
            <dd class="mono">{{ ports(n) }}</dd>
            <dt>Detected Services</dt>
            <dd>{{ n.services.join(', ') || '–' }}</dd>
            <dt>Monitoring Status</dt>
            <dd>{{ monitoring(n) }}</dd>
            <dt>CPU / RAM</dt>
            <dd>{{ cpuRam() ?? metricHint(n) }}</dd>
            <dt>Network Throughput</dt>
            <dd>{{ throughput() ?? metricHint(n) }}</dd>
            <dt>Last Scan</dt>
            <dd>{{ n.lastScan ? time(n.lastScan) : '–' }}</dd>
          </dl>
          @if (n.hostGroups.length) {
            <p><span class="dim">Gruppen:</span> {{ n.hostGroups.join(', ') }}</p>
          }
          @if (n.segment) {
            <p><span class="dim">Segment:</span> {{ n.segment }}</p>
          }

          <h3>Belegte Verbindungen ({{ store.selectedEdges().length }})</h3>
          @if (store.selectedEdges().length === 0) {
            <p class="dim">
              Keine – weder Traceroute noch Zabbix-Map noch eine manuelle Zuordnung.
            </p>
          }
          <ul class="edges">
            @for (e of store.selectedEdges(); track e.id) {
              <li>
                <button type="button" class="link" (click)="store.selectEdge(e.id)">
                  {{ other(e, n.key) }}
                </button>
                <span class="dim">{{ title(e) }}{{ e.label ? ' · ' + e.label : '' }}</span>
              </li>
            }
          </ul>

          @if (n.notes.length) {
            <h3>Hinweise</h3>
            <ul>
              @for (x of n.notes; track x) {
                <li>{{ x }}</li>
              }
            </ul>
          }

          <h3>Aktionen</h3>
          <div class="actions">
            @if (n.scanId !== null && n.scanHostId !== null) {
              <button type="button" class="outline" (click)="openScanner(n)">
                Im Network Scanner öffnen
              </button>
            }
            @if (n.zabbixServerId !== null && n.zabbixHostId) {
              <button type="button" class="outline" (click)="openMonitoring(n)">
                Im Monitoring öffnen
              </button>
            }
            <button type="button" class="outline" (click)="store.startConnect(n.key)">
              Manuelle Verbindung hinzufügen
            </button>
          </div>

          <h3>Korrigieren</h3>
          <div class="override">
            <label
              ><span class="dim">Bezeichnung</span>
              <input
                type="text"
                maxlength="200"
                [value]="n.overridden.customLabel ?? ''"
                (change)="label.set($any($event.target).value)"
            /></label>
            <label
              ><span class="dim">Gerätetyp</span>
              <select (change)="type.set($any($event.target).value)">
                <option value="" [selected]="!n.overridden.deviceType">automatisch</option>
                @for (t of types; track t) {
                  <option [value]="t" [selected]="n.overridden.deviceType === t">
                    {{ deviceLabels[t] }}
                  </option>
                }
              </select>
            </label>
            <label
              ><span class="dim">Gruppe</span>
              <input
                type="text"
                maxlength="200"
                [value]="n.overridden.groupName ?? ''"
                (change)="group.set($any($event.target).value)"
            /></label>
            <button type="button" (click)="saveOverride(n)">Übernehmen</button>
            @if (overrideError(); as err) {
              <p class="error" role="alert">{{ err }}</p>
            }
          </div>
        </div>
      </section>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    section {
      display: flex;
      flex-direction: column;
      min-height: 0;
      height: 100%;
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
    }
    h2 {
      font-size: 14px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    h3 {
      font-size: 12px;
      margin: 12px 0 4px;
    }
    .grow {
      flex: 1;
    }
    .body {
      overflow: auto;
      padding: 8px 10px;
    }
    .fields {
      display: grid;
      grid-template-columns: 130px 1fr;
      gap: 4px 8px;
      margin: 8px 0;
    }
    .fields dt {
      color: var(--text-dim);
    }
    .fields dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    ul {
      margin: 0;
      padding-left: 18px;
    }
    .edges {
      list-style: none;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .edges li {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .link {
      background: none;
      border: none;
      padding: 0;
      color: var(--accent);
      cursor: pointer;
      text-decoration: underline;
    }
    .actions,
    .override {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: end;
    }
    .override label {
      display: grid;
      gap: 2px;
    }
    .notes {
      white-space: pre-wrap;
    }
    .error {
      color: var(--danger);
    }
  `,
})
export class TopologyDetail {
  protected readonly store = inject(TopologyStore);
  private readonly router = inject(Router);
  protected readonly close = X;
  protected readonly deviceLabels = DEVICE_LABELS;
  protected readonly types = DEVICE_TYPES;
  protected readonly time = formatDateTime;
  protected readonly title = edgeTitle;
  protected readonly origin = originOf;

  protected readonly label = signal<string | null>(null);
  protected readonly type = signal<string | null>(null);
  protected readonly group = signal<string | null>(null);
  protected readonly overrideError = signal<string | null>(null);

  protected readonly cpuRam = computed(() =>
    metricText(
      this.store.metrics()?.metrics ?? null,
      ['cpu', 'memory'],
      (k, v) => `${k === 'cpu' ? 'CPU' : 'RAM'} ${formatPercent(v)}`,
    ),
  );
  protected readonly throughput = computed(() =>
    metricText(
      this.store.metrics()?.metrics ?? null,
      ['netIn', 'netOut'],
      (k, v) => `${k === 'netIn' ? '↓' : '↑'} ${formatBitrate(v)}`,
    ),
  );

  constructor() {
    // edits of another node do not carry over
    effect(() => {
      this.store.selectedKey();
      this.label.set(null);
      this.type.set(null);
      this.group.set(null);
      this.overrideError.set(null);
    });
  }

  protected nameOf(key: string): string {
    return this.store.graph()?.nodes.find((n) => n.key === key)?.label ?? key;
  }

  protected other(e: TopologyEdge, key: string): string {
    return this.nameOf(e.source === key ? e.target : e.source);
  }

  protected statusText(n: TopologyNode): string {
    const sev = n.problemSeverity;
    return (
      STATUS_LABELS[n.status] + (n.status === 'warning' && sev ? ` (Problem Stufe ${sev})` : '')
    );
  }

  protected typeSource(n: TopologyNode): string {
    return TYPE_SOURCE_LABELS[n.deviceTypeSource] ?? '';
  }

  protected ips(n: TopologyNode): string {
    return [n.ip, n.ipv6].filter(Boolean).join(', ') || '–';
  }

  protected ports(n: TopologyNode): string {
    if (n.openPorts.length === 0) return n.sources.includes('nmap') ? 'keine offenen' : '–';
    return n.openPorts.map((p) => `${p.port}/${p.protocol}`).join(', ');
  }

  protected monitoring(n: TopologyNode): string {
    switch (n.monitoringStatus) {
      case null:
        return 'nicht in Zabbix';
      case 'available':
        return 'überwacht, erreichbar';
      case 'unavailable':
        return 'überwacht, nicht erreichbar';
      case 'disabled':
        return 'in Zabbix ausgeschaltet';
      default:
        return 'überwacht, Zustand unbekannt';
    }
  }

  protected metricHint(n: TopologyNode): string {
    if (n.zabbixHostId === null) return '– (nur mit Zabbix)';
    if (this.store.metricsError()) return `– (${this.store.metricsError()})`;
    return this.store.metrics() ? '– (kein passendes Item)' : 'wird geladen …';
  }

  protected openScanner(n: TopologyNode): void {
    void this.router.navigate(['/network-scanner'], {
      queryParams: { scan: n.scanId, host: n.scanHostId },
    });
  }

  protected openMonitoring(n: TopologyNode): void {
    void this.router.navigate(['/monitoring'], {
      queryParams: { server: n.zabbixServerId, host: n.zabbixHostId },
    });
  }

  protected async saveOverride(n: TopologyNode): Promise<void> {
    const pick = (changed: string | null, old: string | null) =>
      (changed ?? old ?? '').trim() || null;
    const err = await this.store.setOverride(n.key, {
      customLabel: pick(this.label(), n.overridden.customLabel),
      deviceType: (pick(this.type(), n.overridden.deviceType) as TopologyDeviceType | null) ?? null,
      groupName: pick(this.group(), n.overridden.groupName),
    });
    this.overrideError.set(err?.message ?? null);
    if (!err) {
      this.label.set(null);
      this.type.set(null);
      this.group.set(null);
    }
  }
}
