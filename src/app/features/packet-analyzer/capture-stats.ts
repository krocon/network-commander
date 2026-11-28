import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import { ConversationRow, EndpointRow, StatsLayer } from '../../core/models/capture.models';
import { Chart, ChartRange } from '../../shared/chart/chart';
import { DataColumn, DataTable, TableMenuAction, TableMenuItem } from '../../shared/data-table';
import { formatBitrate, formatBytes } from '../../shared/format';
import { StatusBadge } from '../../shared/status-badge';
import { AnalysisStore } from './analysis.store';
import { CaptureStore } from './capture.store';
import {
  SEVERITY_LABEL,
  conversationFilter,
  endpointFilter,
  expertCounts,
  hierarchyRows,
  ioChart,
  lengthChart,
  severityKind,
  timeRangeFilter,
} from './capture-stats-logic';

type StatsTab =
  'traffic' | 'hierarchy' | 'endpoints' | 'conversations' | 'io' | 'lengths' | 'expert';

interface EndpointView {
  key: string;
  address: string;
  port: string;
  packets: number;
  bytes: string;
  tx: string;
  rx: string;
  row: EndpointRow;
}

interface ConversationView {
  key: string;
  a: string;
  b: string;
  frames: number;
  bytes: string;
  aToB: string;
  bToA: string;
  start: string;
  duration: string;
  row: ConversationRow;
}

/**
 * Statistics of the open capture from TShark's taps. Each tab loads when opened, for the display
 * filter that is applied. Rows lead to a filter; the I/O graph's zoomed range becomes one.
 */
@Component({
  selector: 'app-capture-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, DataTable, StatusBadge],
  template: `
    <div class="tabs" role="tablist" aria-label="Statistiken">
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
      <span class="grow"></span>
      @if (store.displayFilter()) {
        <span class="dim"
          >Filter: <code class="mono">{{ store.displayFilter() }}</code></span
        >
      }
    </div>
    <div class="body" role="tabpanel">
      @switch (tab()) {
        @case ('traffic') {
          @if (analysis.traffic(); as l) {
            @if (l.loading) {
              <p class="dim">Wird berechnet …</p>
            } @else if (l.error) {
              <p class="error" role="alert">{{ l.error }}</p>
            } @else if (l.value; as t) {
              <dl class="kpis">
                <div>
                  <dt>Pakete</dt>
                  <dd>{{ t.packets }}</dd>
                </div>
                <div>
                  <dt>Bytes</dt>
                  <dd>{{ bytes(t.bytes) }}</dd>
                </div>
                <div>
                  <dt>Dauer</dt>
                  <dd>{{ t.durationSecs.toFixed(3) }} s</dd>
                </div>
                <div>
                  <dt>Ø Pakete/s</dt>
                  <dd>{{ t.packetsPerSec.toFixed(1) }}</dd>
                </div>
                <div>
                  <dt>Ø Bitrate</dt>
                  <dd>{{ bitrate(t.bitsPerSec) }}</dd>
                </div>
                <div>
                  <dt>Ø Paketgröße</dt>
                  <dd>{{ t.avgPacketSize.toFixed(0) }} B</dd>
                </div>
              </dl>
              <div class="two">
                <section>
                  <h3>Top-Protokolle</h3>
                  <ol>
                    @for (p of t.topProtocols; track p.name) {
                      <li>
                        {{ p.name }}
                        <span class="dim">{{ p.packets }} Pakete · {{ bytes(p.bytes) }}</span>
                      </li>
                    }
                  </ol>
                </section>
                <section>
                  <h3>Top-Talker</h3>
                  <ol>
                    @for (p of t.topTalkers; track p.name) {
                      <li class="mono">
                        {{ p.name }} <span class="dim">{{ p.packets }} · {{ bytes(p.bytes) }}</span>
                      </li>
                    }
                  </ol>
                </section>
              </div>
            }
          }
        }
        @case ('hierarchy') {
          @if (analysis.hierarchy().loading) {
            <p class="dim">Wird berechnet …</p>
          } @else if (analysis.hierarchy().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          } @else {
            <table class="phs">
              <thead>
                <tr>
                  <th scope="col">Protokoll</th>
                  <th scope="col">Anteil</th>
                  <th scope="col">Pakete</th>
                  <th scope="col">Bytes</th>
                  <th scope="col"><span class="sr">Aktion</span></th>
                </tr>
              </thead>
              <tbody>
                @for (r of hierarchy(); track r.key) {
                  <tr>
                    <td [style.padding-left.px]="6 + r.depth * 16">{{ r.protocol }}</td>
                    <td class="bar">
                      <span class="fill" [style.width.%]="r.bar"></span
                      ><span>{{ r.percent }} %</span>
                    </td>
                    <td>{{ r.frames }}</td>
                    <td>{{ r.bytes }}</td>
                    <td>
                      <button type="button" class="link" (click)="filter.emit(r.protocol)">
                        als Filter
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        }
        @case ('endpoints') {
          <div class="layer" role="group" aria-label="Schicht">
            @for (l of layers; track l.id) {
              <button
                type="button"
                class="chip"
                [attr.aria-pressed]="layer() === l.id"
                (click)="layer.set(l.id)"
              >
                {{ l.label }}
              </button>
            }
          </div>
          @if (analysis.endpoints().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          }
          <app-data-table
            class="table"
            label="Endpoints"
            [toolbar]="true"
            [rows]="endpoints()"
            [columns]="endpointColumns"
            [menuItems]="filterMenu"
            (menuAction)="onEndpoint($event)"
          />
        }
        @case ('conversations') {
          <div class="layer" role="group" aria-label="Schicht">
            @for (l of layers; track l.id) {
              <button
                type="button"
                class="chip"
                [attr.aria-pressed]="layer() === l.id"
                (click)="layer.set(l.id)"
              >
                {{ l.label }}
              </button>
            }
          </div>
          @if (analysis.conversations().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          }
          <app-data-table
            class="table"
            label="Conversations"
            [toolbar]="true"
            [rows]="conversations()"
            [columns]="conversationColumns"
            [menuItems]="filterMenu"
            (menuAction)="onConversation($event)"
          />
        }
        @case ('io') {
          <div class="layer">
            <label
              >Intervall
              <select (change)="interval.set(+$any($event.target).value)">
                @for (i of intervals; track i) {
                  <option [value]="i" [selected]="interval() === i">{{ i }} s</option>
                }
              </select>
            </label>
            <span class="grow"></span>
            @if (range(); as r) {
              <span class="dim">Auswahl {{ r.start.toFixed(2) }}–{{ r.end.toFixed(2) }} s</span>
              <button type="button" class="primary" (click)="applyRange(r)">
                Zeitbereich als Display-Filter anwenden
              </button>
            } @else {
              <span class="dim">Mit Mausrad oder Schieberegler einen Zeitbereich wählen.</span>
            }
          </div>
          @if (analysis.io().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          }
          <app-chart
            class="chart"
            title="Pakete und Bytes je Intervall"
            [spec]="io()"
            (zoomed)="range.set($event)"
          />
        }
        @case ('lengths') {
          @if (analysis.lengths().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          }
          <div class="two">
            <app-chart class="chart" title="Verteilung der Paketlängen" [spec]="lengths()" />
            <table class="phs">
              <thead>
                <tr>
                  <th scope="col">Länge</th>
                  <th scope="col">Pakete</th>
                  <th scope="col">Ø</th>
                  <th scope="col">Anteil</th>
                </tr>
              </thead>
              <tbody>
                @for (b of analysis.lengths().value ?? []; track b.label) {
                  <tr>
                    <td>{{ b.label }}</td>
                    <td>{{ b.count }}</td>
                    <td>{{ b.average ?? '–' }}</td>
                    <td>{{ b.percent }} %</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        @case ('expert') {
          @if (analysis.expert().loading) {
            <p class="dim">Wird berechnet …</p>
          } @else if (analysis.expert().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          } @else {
            <div class="layer" role="group" aria-label="Schweregrad">
              <button
                type="button"
                class="chip"
                [attr.aria-pressed]="severity() === ''"
                (click)="severity.set('')"
              >
                alle
              </button>
              @for (s of severities; track s) {
                <button
                  type="button"
                  class="chip"
                  [attr.aria-pressed]="severity() === s"
                  (click)="severity.set(s)"
                >
                  {{ severityLabel[s] }} {{ counts()[s] }}
                </button>
              }
            </div>
            <ul class="expert">
              @for (e of expert(); track $index) {
                <li>
                  <app-status-badge [kind]="kind(e.severity)">{{
                    severityLabel[e.severity] ?? e.severity
                  }}</app-status-badge>
                  <span class="dim">{{ e.group }} · {{ e.protocol }}</span>
                  <span class="summary">{{ e.summary }}</span>
                  <span class="dim">{{ e.count }}×</span>
                  <button type="button" class="link" (click)="jump.emit(e.firstFrame)">
                    zu Paket {{ e.firstFrame }}
                  </button>
                </li>
              } @empty {
                <li class="dim">Keine Einträge.</li>
              }
            </ul>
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
    }
    .tabs,
    .layer {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
      margin-bottom: 8px;
    }
    .grow {
      flex: 1;
    }
    .body {
      flex: 1;
      min-height: 0;
      overflow: auto;
      display: flex;
      flex-direction: column;
    }
    .error {
      color: var(--danger);
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(6, minmax(0, 1fr));
      gap: 10px;
      margin: 0 0 12px;
    }
    .kpis dt {
      color: var(--text-dim);
      font-size: 12px;
    }
    .kpis dd {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
    }
    .two {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    h3 {
      font-size: 12px;
      margin: 0 0 6px;
    }
    ol {
      margin: 0;
      padding-left: 20px;
    }
    .phs {
      border-collapse: collapse;
      width: 100%;
    }
    .phs th,
    .phs td {
      text-align: left;
      padding: 3px 8px;
      border-bottom: 1px solid var(--border);
    }
    .phs th {
      color: var(--text-dim);
    }
    .bar {
      position: relative;
      width: 220px;
    }
    .bar .fill {
      position: absolute;
      left: 4px;
      top: 4px;
      bottom: 4px;
      background: var(--row-selected);
      border-radius: 2px;
    }
    .bar span:last-child {
      position: relative;
    }
    .sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .link {
      color: var(--accent);
    }
    .table {
      flex: 1;
      min-height: 260px;
    }
    .chart {
      height: 300px;
    }
    .expert {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .expert li {
      display: flex;
      gap: 10px;
      align-items: center;
      padding: 4px 0;
      border-bottom: 1px solid var(--border);
    }
    .summary {
      flex: 1;
    }
  `,
})
export class CaptureStats {
  /** A filter to apply (from a row or a time range). */
  readonly filter = output<string>();
  /** Jump to a frame in the packet table. */
  readonly jump = output<number>();

  protected readonly store = inject(CaptureStore);
  protected readonly analysis = inject(AnalysisStore);
  protected readonly bytes = formatBytes;
  protected readonly bitrate = formatBitrate;
  protected readonly kind = severityKind;
  protected readonly severityLabel = SEVERITY_LABEL;
  protected readonly severities = ['error', 'warning', 'note', 'chat'];
  protected readonly intervals = [0.01, 0.1, 1, 10, 60];
  protected readonly tabs: readonly { id: StatsTab; label: string }[] = [
    { id: 'traffic', label: 'Traffic' },
    { id: 'hierarchy', label: 'Protocol Hierarchy' },
    { id: 'endpoints', label: 'Endpoints' },
    { id: 'conversations', label: 'Conversations' },
    { id: 'io', label: 'I/O Graph' },
    { id: 'lengths', label: 'Paketlängen' },
    { id: 'expert', label: 'Expert Info' },
  ];
  protected readonly layers: readonly { id: StatsLayer; label: string }[] = [
    { id: 'ethernet', label: 'Ethernet' },
    { id: 'ipv4', label: 'IPv4' },
    { id: 'ipv6', label: 'IPv6' },
    { id: 'tcp', label: 'TCP' },
    { id: 'udp', label: 'UDP' },
  ];
  protected readonly filterMenu: readonly TableMenuItem[] = [
    { id: 'filter', label: 'Als Display-Filter anwenden', needsRows: true },
  ];
  protected readonly tab = signal<StatsTab>('traffic');
  protected readonly layer = signal<StatsLayer>('ipv4');
  protected readonly interval = signal(1);
  protected readonly range = signal<ChartRange | null>(null);
  protected readonly severity = signal('');

  protected readonly hierarchy = computed(() =>
    hierarchyRows(this.analysis.hierarchy().value ?? []),
  );
  protected readonly io = computed(() => ioChart(this.analysis.io().value ?? []));
  protected readonly lengths = computed(() => lengthChart(this.analysis.lengths().value ?? []));
  protected readonly counts = computed(() => expertCounts(this.analysis.expert().value ?? []));
  protected readonly expert = computed(() =>
    (this.analysis.expert().value ?? []).filter(
      (e) => !this.severity() || e.severity === this.severity(),
    ),
  );
  protected readonly endpoints = computed<EndpointView[]>(() =>
    (this.analysis.endpoints().value ?? []).map((r, i) => ({
      key: String(i),
      address: r.address,
      port: r.port === null ? '' : String(r.port),
      packets: r.packets,
      bytes: formatBytes(r.bytes),
      tx: `${r.txPackets} / ${formatBytes(r.txBytes)}`,
      rx: `${r.rxPackets} / ${formatBytes(r.rxBytes)}`,
      row: r,
    })),
  );
  protected readonly conversations = computed<ConversationView[]>(() =>
    (this.analysis.conversations().value ?? []).map((r, i) => ({
      key: String(i),
      a: r.a,
      b: r.b,
      frames: r.frames,
      bytes: formatBytes(r.bytes),
      aToB: `${r.aToBFrames} / ${formatBytes(r.aToBBytes)}`,
      bToA: `${r.bToAFrames} / ${formatBytes(r.bToABytes)}`,
      start: `${r.relStart.toFixed(3)} s`,
      duration: `${r.duration.toFixed(3)} s`,
      row: r,
    })),
  );
  protected readonly endpointColumns: readonly DataColumn<EndpointView>[] = [
    { property: 'address', label: 'Adresse' },
    { property: 'port', label: 'Port', width: 70 },
    { property: 'packets', label: 'Pakete', width: 80 },
    { property: 'bytes', label: 'Bytes', width: 90 },
    { property: 'tx', label: 'Gesendet', width: 140 },
    { property: 'rx', label: 'Empfangen', width: 140 },
  ];
  protected readonly conversationColumns: readonly DataColumn<ConversationView>[] = [
    { property: 'a', label: 'Adresse A' },
    { property: 'b', label: 'Adresse B' },
    { property: 'frames', label: 'Pakete', width: 80 },
    { property: 'bytes', label: 'Bytes', width: 90 },
    { property: 'aToB', label: 'A → B', width: 130 },
    { property: 'bToA', label: 'B → A', width: 130 },
    { property: 'start', label: 'Start', width: 90 },
    { property: 'duration', label: 'Dauer', width: 90 },
  ];

  constructor() {
    // load the open tab for the open capture and filter
    effect(() => {
      const tab = this.tab();
      const layer = this.layer();
      const interval = this.interval();
      this.store.activeId();
      this.store.displayFilter();
      untracked(() => {
        this.range.set(null);
        switch (tab) {
          case 'traffic':
            return void this.analysis.loadTraffic();
          case 'hierarchy':
            return void this.analysis.loadHierarchy();
          case 'endpoints':
            return void this.analysis.loadEndpoints(layer);
          case 'conversations':
            return void this.analysis.loadConversations(layer);
          case 'io':
            return void this.analysis.loadIo(interval);
          case 'lengths':
            return void this.analysis.loadLengths();
          case 'expert':
            return void this.analysis.loadExpert();
        }
      });
    });
  }

  protected onEndpoint(a: TableMenuAction<EndpointView>): void {
    const r = a.rows[0];
    if (r) this.filter.emit(endpointFilter(this.layer(), r.row));
  }

  protected onConversation(a: TableMenuAction<ConversationView>): void {
    const r = a.rows[0];
    if (r) this.filter.emit(conversationFilter(this.layer(), r.row));
  }

  protected applyRange(r: ChartRange): void {
    this.filter.emit(timeRangeFilter(r.start, r.end));
  }
}
