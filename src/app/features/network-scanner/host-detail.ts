import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Lock, X } from 'lucide';
import { ScanHost } from '../../core/models/scanner.models';
import { DataColumn, DataTable, tableHeight } from '../../shared/data-table';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import { TextViewer } from '../../shared/text-viewer';
import {
  PortRow,
  deviceTypeLabel,
  hostAddress,
  portRows,
  portStateKind,
  reasonText,
} from './scanner-logic';
import { NetworkScannerStore } from './scanner.store';

type Tab = 'overview' | 'ports' | 'os' | 'scripts' | 'trace' | 'raw';

/** The right panel of the scanner: one host with its ports, OS matches, scripts and the raw XML. */
@Component({
  selector: 'app-host-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, Icon, StatusBadge, TextViewer],
  host: { role: 'region', '[attr.aria-label]': '"Host " + address()' },
  template: `
    <header>
      <h2 class="mono">{{ address() }}</h2>
      <app-status-badge [kind]="host().status === 'up' ? 'online' : 'offline'">
        {{ host().status === 'up' ? 'online' : host().status }}
      </app-status-badge>
      <span class="grow"></span>
      <button type="button" aria-label="Details schließen" (click)="closed.emit()">
        <app-icon [icon]="icons.close" [size]="14" />
      </button>
    </header>
    <div class="tabs" role="tablist" aria-label="Ansicht">
      @for (t of tabs; track t.id) {
        <button
          type="button"
          role="tab"
          [attr.aria-selected]="tab() === t.id"
          [class.active]="tab() === t.id"
          (click)="choose(t.id)"
        >
          {{ t.label }}
        </button>
      }
    </div>
    <div class="body" role="tabpanel">
      @switch (tab()) {
        @case ('overview') {
          <dl>
            <dt>Hostname</dt>
            <dd>{{ host().hostname ?? '–' }}</dd>
            <dt>IPv4</dt>
            <dd class="mono">{{ host().ip ?? '–' }}</dd>
            <dt>IPv6</dt>
            <dd class="mono">{{ host().ipv6 ?? '–' }}</dd>
            <dt>MAC</dt>
            <dd class="mono">{{ host().mac ?? '–' }}</dd>
            <dt>Hersteller</dt>
            <dd>{{ host().vendor ?? '–' }}</dd>
            <dt>Gerätetyp</dt>
            <dd>{{ device() }}</dd>
            <dt>Betriebssystem</dt>
            <dd>
              {{ host().osName ?? '–' }}
              @if (host().osAccuracy !== null) {
                <span class="dim">({{ host().osAccuracy }} %)</span>
              }
            </dd>
            <dt>Segment</dt>
            <dd class="mono">{{ host().segment ?? '–' }}</dd>
            <dt>Offene Ports</dt>
            <dd>{{ host().openPortCount }} von {{ host().ports.length }} geprüften</dd>
            <dt>Grund</dt>
            <dd>{{ reason() }}</dd>
            <dt>Zuletzt gesehen</dt>
            <dd>{{ host().lastSeen > 0 ? time(host().lastSeen) : '–' }}</dd>
          </dl>
        }
        @case ('ports') {
          @if (host().ports.length === 0) {
            <p class="dim">Keine Ports geprüft (Host Discovery) oder alle geschlossen.</p>
          } @else {
            <ul class="ports">
              @for (row of ports(); track row.key) {
                <li>
                  <app-status-badge [kind]="stateKind(row.state)">{{ row.state }}</app-status-badge>
                  <span class="mono port">{{ row.port }}</span>
                  <span class="svc">{{ row.service || '?' }}</span>
                  @if (row.tls) {
                    <span class="tls" title="Dienst über SSL/TLS">
                      <app-icon [icon]="icons.lock" [size]="12" /> TLS
                    </span>
                  }
                  <span class="dim cat">{{ row.category }}</span>
                  @if (row.product) {
                    <span class="product">{{ row.product }}</span>
                  }
                </li>
              }
            </ul>
          }
        }
        @case ('os') {
          @if (host().osMatches.length === 0) {
            <p class="dim">Keine OS-Erkennung in diesem Scan (Option „Betriebssystem“).</p>
          } @else {
            <app-data-table
              label="OS-Matches"
              [style.height.px]="osHeight()"
              [rows]="osRows()"
              [columns]="osColumns"
            />
          }
        }
        @case ('scripts') {
          @if (scripts().length === 0) {
            <p class="dim">Keine Skriptergebnisse.</p>
          } @else {
            @for (s of scripts(); track s.key) {
              <section class="script">
                <h3 class="mono">{{ s.title }}</h3>
                <pre class="mono">{{ s.output }}</pre>
              </section>
            }
          }
        }
        @case ('trace') {
          @if (host().trace.length === 0) {
            <p class="dim">
              Keine Traceroute in diesem Scan (Option „Traceroute“, braucht Rechte).
            </p>
          } @else {
            <table class="hops">
              <caption class="dim">
                Weg zu
                {{
                  address()
                }}
              </caption>
              <thead>
                <tr>
                  <th scope="col">TTL</th>
                  <th scope="col">IP</th>
                  <th scope="col">Hostname</th>
                  <th scope="col">RTT</th>
                </tr>
              </thead>
              <tbody>
                @for (hop of host().trace; track hop.ttl) {
                  <tr>
                    <td>{{ hop.ttl }}</td>
                    <td class="mono">{{ hop.ip }}</td>
                    <td>{{ hop.host ?? '–' }}</td>
                    <td>{{ hop.rttMs !== null ? hop.rttMs + ' ms' : '–' }}</td>
                  </tr>
                }
              </tbody>
            </table>
          }
        }
        @case ('raw') {
          @if (store.rawXml(); as xml) {
            <app-text-viewer class="raw" label="Roh-XML des Scans" language="xml" [text]="xml" />
          } @else {
            <p class="dim">Roh-XML wird geladen …</p>
          }
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg-panel);
      border-left: 1px solid var(--border);
    }
    header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 12px 6px;
    }
    header h2 {
      font-size: 15px;
    }
    .grow {
      flex: 1;
    }
    .tabs {
      display: flex;
      gap: 2px;
      padding: 0 8px;
      border-bottom: 1px solid var(--border);
    }
    .tabs button {
      border-radius: var(--radius) var(--radius) 0 0;
      padding: 5px 9px;
    }
    .tabs button.active {
      background: var(--bg-raised);
      border-color: var(--border);
      border-bottom-color: var(--bg-raised);
      font-weight: 600;
    }
    .body {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
    }
    dl {
      display: grid;
      grid-template-columns: 120px 1fr;
      gap: 5px 10px;
      margin: 0;
    }
    dt {
      color: var(--text-dim);
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .ports {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .ports li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 10px;
      padding: 5px 0;
      border-bottom: 1px solid var(--border);
    }
    .port {
      min-width: 70px;
    }
    .svc {
      font-weight: 600;
    }
    .tls {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 11px;
      padding: 0 5px;
      border: 1px solid var(--ok);
      border-radius: 8px;
    }
    .product {
      flex-basis: 100%;
      color: var(--text-dim);
    }
    .script h3 {
      font-size: 12px;
      margin: 8px 0 4px;
    }
    .script pre {
      margin: 0;
      padding: 6px 8px;
      background: var(--bg-app);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-size: 12px;
    }
    .hops {
      border-collapse: collapse;
      width: 100%;
    }
    .hops caption {
      text-align: left;
      padding-bottom: 4px;
    }
    .hops th,
    .hops td {
      text-align: left;
      padding: 4px 6px;
      border-bottom: 1px solid var(--border);
    }
    .hops th {
      color: var(--text-dim);
      font-weight: 600;
    }
    .raw {
      flex: 1;
      min-height: 240px;
      border: 1px solid var(--border);
    }
  `,
})
export class HostDetail {
  readonly host = input.required<ScanHost>();
  readonly closed = output<void>();

  protected readonly store = inject(NetworkScannerStore);
  protected readonly icons = { close: X, lock: Lock };
  protected readonly time = formatDateTime;
  protected readonly stateKind = portStateKind;
  protected readonly tabs: readonly { id: Tab; label: string }[] = [
    { id: 'overview', label: 'Übersicht' },
    { id: 'ports', label: 'Ports' },
    { id: 'os', label: 'OS' },
    { id: 'scripts', label: 'Skripte' },
    { id: 'trace', label: 'Traceroute' },
    { id: 'raw', label: 'Roh-XML' },
  ];
  protected readonly tab = signal<Tab>('overview');

  protected readonly address = computed(() => hostAddress(this.host()));
  protected readonly device = computed(() => deviceTypeLabel(this.host().deviceType));
  protected readonly reason = computed(() => reasonText(this.host().reason));
  protected readonly ports = computed<PortRow[]>(() => portRows(this.host().ports));
  protected readonly osColumns: readonly DataColumn<{
    name: string;
    accuracy: string;
    type: string;
    family: string;
  }>[] = [
    { property: 'name', label: 'Betriebssystem' },
    { property: 'accuracy', label: 'Genauigkeit', width: 90 },
    { property: 'type', label: 'Gerätetyp', width: 120 },
    { property: 'family', label: 'Familie', width: 120 },
  ];
  protected readonly osRows = computed(() =>
    this.host().osMatches.map((m) => ({
      name: m.name,
      accuracy: `${m.accuracy} %`,
      type: deviceTypeLabel(m.deviceType),
      family: [m.vendor, m.family, m.generation].filter(Boolean).join(' '),
    })),
  );
  protected readonly osHeight = computed(() => tableHeight(Math.min(8, this.osRows().length)));
  protected readonly scripts = computed(() => [
    ...this.host().scripts.map((s) => ({ key: `host-${s.id}`, title: s.id, output: s.output })),
    ...this.host().ports.flatMap((p) =>
      p.scripts.map((s) => ({
        key: `${p.port}/${p.protocol}-${s.id}`,
        title: `${p.port}/${p.protocol} · ${s.id}`,
        output: s.output,
      })),
    ),
  ]);

  protected choose(tab: Tab): void {
    this.tab.set(tab);
    if (tab === 'raw' && this.store.rawXml() === null) void this.store.loadRawXml();
  }
}
