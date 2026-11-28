import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { Maximize, Minus, Plus, RefreshCw } from 'lucide';
import { describeError } from '../../core/errors/app-error';
import { SavedPosition, TopologyStatus } from '../../core/models/topology.models';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import { MonitoringStore } from '../monitoring/monitoring.store';
import { NetworkScannerStore } from '../network-scanner/scanner.store';
import { TopologyDetail } from './topology-detail';
import { TopologyGraph } from './topology-graph';
import {
  DEVICE_LABELS,
  DEVICE_SHAPES,
  DEVICE_TYPES,
  EVIDENCE_LABELS,
  STATUS_LABELS,
  STATUS_SYMBOLS,
  SourceFilter,
  buildElements,
  evidenceHint,
  originOf,
  searchNodes,
} from './topology-logic';
import { TopologyStore } from './topology.store';

/**
 * Network Topology: devices of Nmap and Zabbix as a graph. Edges only with evidence (traceroute,
 * Zabbix map, manual). Beside the canvas a device list that works with the keyboard alone.
 */
@Component({
  selector: 'app-network-topology-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, Icon, RouterLink, StatusBadge, TopologyDetail, TopologyGraph],
  host: { class: 'page', '(keydown.escape)': 'cancelConnect()' },
  template: `
    <header class="head">
      <h1>Network Topology</h1>
      <span class="dim">{{ sourceText() }}</span>
      <span class="grow"></span>
      <button
        type="button"
        class="outline"
        [disabled]="store.loading()"
        (click)="store.load({ live: true })"
        title="Hosts, Probleme und Maps jetzt von Zabbix holen"
      >
        <app-icon [icon]="refresh" [size]="14" />
        {{ store.loading() ? 'Lädt …' : 'Aktualisieren' }}
      </button>
    </header>

    <div class="bar" role="group" aria-label="Datenquellen">
      <label
        ><span class="dim">Nmap-Scan</span>
        <select (change)="pickScan($any($event.target).value)" [disabled]="!store.query().useNmap">
          <option value="" [selected]="store.query().scanId === null">neuester</option>
          @for (s of scans(); track s.id) {
            <option [value]="s.id" [selected]="store.query().scanId === s.id">
              #{{ s.id }} {{ s.label }} · {{ time(s.startedAt) }}
            </option>
          }
        </select>
      </label>
      <label
        ><span class="dim">Zabbix-Server</span>
        <select
          (change)="pickServer($any($event.target).value)"
          [disabled]="!store.query().useZabbix"
        >
          <option value="" [selected]="store.query().zabbixServerId === null">
            erster aktiver
          </option>
          @for (z of monitoring.servers(); track z.id) {
            <option [value]="z.id" [selected]="store.query().zabbixServerId === z.id">
              {{ z.name }}
            </option>
          }
        </select>
      </label>
      <label class="check"
        ><input
          type="checkbox"
          [checked]="store.query().useNmap"
          (change)="store.load({ useNmap: $any($event.target).checked })"
        />Nmap</label
      >
      <label class="check"
        ><input
          type="checkbox"
          [checked]="store.query().useZabbix"
          (change)="store.load({ useZabbix: $any($event.target).checked })"
        />Zabbix</label
      >
      <label class="check"
        ><input
          type="checkbox"
          [checked]="store.query().includeManual"
          (change)="store.load({ includeManual: $any($event.target).checked })"
        />Manuelle Verbindungen</label
      >
      <span class="grow"></span>
      <label
        ><span class="dim">Gruppierung</span>
        <select (change)="store.groupMode.set($any($event.target).value)">
          <option value="segment" [selected]="store.groupMode() === 'segment'">
            Netzwerksegment
          </option>
          <option value="hostgroup" [selected]="store.groupMode() === 'hostgroup'">
            Hostgruppe
          </option>
          <option value="none" [selected]="store.groupMode() === 'none'">keine</option>
        </select>
      </label>
    </div>

    <div class="bar" role="group" aria-label="Filter">
      <label
        ><span class="dim">Gerätetyp</span>
        <select (change)="setTypes($any($event.target).value)">
          <option value="">alle</option>
          @for (t of types; track t) {
            <option [value]="t">{{ deviceLabels[t] }}</option>
          }
        </select>
      </label>
      <label
        ><span class="dim">Status</span>
        <select (change)="setStatus($any($event.target).value)">
          <option value="">alle</option>
          @for (s of statuses; track s) {
            <option [value]="s">{{ statusSymbols[s] }} {{ statusLabels[s] }}</option>
          }
        </select>
      </label>
      <label
        ><span class="dim">Segment</span>
        <select (change)="setSegment($any($event.target).value)">
          <option value="*">alle</option>
          @for (s of store.segments(); track s) {
            <option [value]="s">{{ s || 'ohne Segment' }}</option>
          }
        </select>
      </label>
      <label
        ><span class="dim">Quelle</span>
        <select (change)="store.setFilter({ source: $any($event.target).value })">
          @for (s of sources; track s[0]) {
            <option [value]="s[0]">{{ s[1] }}</option>
          }
        </select>
      </label>
      <label class="search"
        ><span class="dim">Suche (Enter springt zum Treffer)</span>
        <input
          type="search"
          placeholder="Name, IP, MAC, Hersteller"
          [value]="search()"
          (input)="search.set($any($event.target).value)"
          (keydown.enter)="jump()"
        />
      </label>
      @if (searchMiss()) {
        <span class="dim" role="status">kein Treffer</span>
      }
      <span class="grow"></span>
      <div class="zoom" role="group" aria-label="Ansicht">
        <button type="button" aria-label="Vergrößern" (click)="graph()?.zoomBy(1.25)">
          <app-icon [icon]="plus" [size]="14" />
        </button>
        <button type="button" aria-label="Verkleinern" (click)="graph()?.zoomBy(0.8)">
          <app-icon [icon]="minus" [size]="14" />
        </button>
        <button type="button" aria-label="Alles zeigen" (click)="graph()?.fit()">
          <app-icon [icon]="fitIcon" [size]="14" />
        </button>
        <button type="button" class="outline" (click)="confirmReset.set(true)">
          Positionen zurücksetzen
        </button>
      </div>
    </div>

    @if (store.error(); as e) {
      <p class="card error" role="alert">{{ describe(e) }}</p>
    }
    @if (store.connectFrom(); as from) {
      <p class="card connect" role="status">
        Verbindung von <strong>{{ nameOf(from) }}</strong>: zweites Gerät im Graph oder in der Liste
        wählen.
        <button type="button" class="outline" (click)="cancelConnect()">Abbrechen (Esc)</button>
      </p>
    }

    @if (store.graph(); as g) {
      @if (g.nodes.length === 0) {
        <section class="card empty">
          <h2>Noch keine Geräte</h2>
          <p>
            Die Topologie entsteht aus einem
            <a routerLink="/network-scanner">Nmap-Scan</a> (mit Traceroute für Verbindungen)
            und/oder den Hosts eines <a routerLink="/integrations">Zabbix-Servers</a>.
          </p>
        </section>
      } @else {
        <p class="stats" role="status">
          {{ g.stats.nodeCount }} Geräte · {{ g.stats.edgeCount }} belegte Verbindungen (Traceroute
          {{ g.stats.byEvidence.traceroute }}, Zabbix {{ g.stats.byEvidence.zabbix }}, manuell
          {{ g.stats.byEvidence.manual }}) · {{ g.stats.mergedCount }} Nmap/Zabbix zusammengelegt
          @if (g.stats.hiddenManual) {
            · {{ g.stats.hiddenManual }} manuelle Verbindungen zu Geräten außerhalb dieser Ansicht
          }
          @if (hint(); as h) {
            <br /><span class="dim">{{ h }}</span>
          }
        </p>
        <div class="work">
          <nav class="list" aria-label="Geräteliste">
            <p class="dim small">{{ listNodes().length }} von {{ g.nodes.length }}</p>
            <ul>
              @for (n of listNodes(); track n.key) {
                <li>
                  <button
                    type="button"
                    [class.active]="store.selectedKey() === n.key"
                    [attr.aria-current]="store.selectedKey() === n.key ? 'true' : null"
                    (click)="pick(n.key)"
                  >
                    <span class="sym" [class]="'s-' + n.status" aria-hidden="true">{{
                      statusSymbols[n.status]
                    }}</span>
                    <span class="name">{{ n.label }}</span>
                    <span class="dim small"
                      >{{ deviceLabels[n.deviceType] }} · {{ statusLabels[n.status] }} ·
                      {{ origin(n) }}</span
                    >
                  </button>
                </li>
              }
            </ul>
          </nav>
          <app-topology-graph
            class="graph"
            [elements]="elements()"
            [selectedKey]="store.selectedKey()"
            [selectedEdgeId]="store.selectedEdgeId()"
            [focusTick]="store.focusTick()"
            [description]="description()"
            (nodeSelected)="pick($event)"
            (edgeSelected)="store.selectEdge($event)"
            (moved)="moved($event)"
          />
          @if (store.selected() || store.selectedEdge()) {
            <app-topology-detail class="detail" />
          }
        </div>
        <ul class="legend" aria-label="Legende">
          @for (t of types; track t) {
            <li><span class="shape" [attr.data-shape]="shapes[t]"></span>{{ deviceLabels[t] }}</li>
          }
          @for (s of statuses; track s) {
            <li>
              <app-status-badge [kind]="s"
                >{{ statusSymbols[s] }} {{ statusLabels[s] }}</app-status-badge
              >
            </li>
          }
          @for (e of evidence; track e[0]) {
            <li><span class="line" [class]="'l-' + e[0]"></span>{{ e[1] }}</li>
          }
        </ul>
      }
    } @else if (store.loading()) {
      <p class="dim">Topologie wird geladen …</p>
    }

    @if (pendingTarget(); as target) {
      <app-confirm-dialog
        title="Manuelle Verbindung anlegen"
        confirmLabel="Anlegen"
        (confirmed)="connect(target)"
        (cancelled)="pendingTarget.set(null)"
      >
        <p>{{ nameOf(store.connectFrom() ?? '') }} ↔ {{ nameOf(target) }}</p>
        <label class="field"
          ><span class="dim">Bezeichnung (z. B. Port, Kabel)</span>
          <input type="text" maxlength="200" (input)="edgeLabel.set($any($event.target).value)"
        /></label>
        <label class="field"
          ><span class="dim">Notiz</span>
          <textarea
            rows="3"
            maxlength="2000"
            (input)="edgeNotes.set($any($event.target).value)"
          ></textarea>
        </label>
        @if (connectError(); as err) {
          <p class="error" role="alert">{{ err }}</p>
        }
      </app-confirm-dialog>
    }
    @if (confirmReset()) {
      <app-confirm-dialog
        title="Positionen zurücksetzen?"
        confirmLabel="Zurücksetzen"
        [danger]="true"
        (confirmed)="reset()"
        (cancelled)="confirmReset.set(false)"
      >
        <p>Alle gespeicherten Positionen werden gelöscht und die Geräte neu angeordnet.</p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 0;
      height: 100%;
    }
    .head,
    .bar {
      display: flex;
      align-items: end;
      gap: 10px;
      flex-wrap: wrap;
    }
    .head {
      align-items: center;
    }
    .bar label {
      display: grid;
      gap: 2px;
    }
    .bar label.check {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .search input {
      width: 220px;
    }
    .grow {
      flex: 1;
    }
    .zoom {
      display: flex;
      gap: 4px;
    }
    .stats {
      margin: 0;
    }
    .connect {
      margin: 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .work {
      flex: 1;
      min-height: 360px;
      display: flex;
      gap: 8px;
    }
    .list {
      width: 240px;
      flex: none;
      overflow: auto;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
      padding: 4px;
    }
    .list ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .list button {
      display: grid;
      grid-template-columns: 16px 1fr;
      width: 100%;
      text-align: left;
      background: none;
      border: none;
      border-radius: 4px;
      padding: 4px;
      color: var(--text);
      cursor: pointer;
    }
    .list button .small {
      grid-column: 2;
    }
    .list button:hover {
      background: var(--bg-hover);
    }
    .list button.active {
      background: var(--row-selected);
    }
    .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .s-online {
      color: var(--status-online);
    }
    .s-offline {
      color: var(--status-offline);
    }
    .s-warning {
      color: var(--status-warning);
    }
    .s-unknown {
      color: var(--status-unknown);
    }
    .small {
      font-size: 11px;
    }
    .graph {
      flex: 1;
      min-width: 0;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
    }
    .detail {
      width: 360px;
      flex: none;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
    }
    .legend {
      list-style: none;
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
      margin: 0;
      padding: 0;
      font-size: 12px;
    }
    .legend li {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .shape {
      width: 12px;
      height: 12px;
      border: 2px solid var(--text-dim);
    }
    .shape[data-shape='ellipse'] {
      border-radius: 50%;
    }
    .shape[data-shape='round-rectangle'] {
      border-radius: 3px;
    }
    .shape[data-shape='diamond'] {
      transform: rotate(45deg) scale(0.8);
    }
    .shape[data-shape='triangle'] {
      width: 0;
      height: 0;
      border-left: 7px solid transparent;
      border-right: 7px solid transparent;
      border-bottom: 12px solid var(--text-dim);
      border-top: 0;
    }
    .shape[data-shape='octagon'] {
      clip-path: polygon(30% 0, 70% 0, 100% 30%, 100% 70%, 70% 100%, 30% 100%, 0 70%, 0 30%);
      background: var(--text-dim);
    }
    .shape[data-shape='hexagon'] {
      clip-path: polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%);
      background: var(--text-dim);
    }
    .line {
      width: 28px;
      border-top: 2px solid var(--text-dim);
    }
    .l-traceroute {
      border-top-style: dashed;
    }
    .l-manual {
      border-top-style: dotted;
      border-top-width: 3px;
    }
    .l-zabbix {
      border-top-width: 3px;
    }
    .field {
      display: grid;
      gap: 2px;
      margin-top: 8px;
    }
    .field input,
    .field textarea {
      width: 100%;
    }
    .error {
      color: var(--danger);
    }
  `,
})
export class NetworkTopologyPage {
  protected readonly store = inject(TopologyStore);
  protected readonly monitoring = inject(MonitoringStore);
  private readonly scanner = inject(NetworkScannerStore);
  protected readonly graph = viewChild(TopologyGraph);

  protected readonly refresh = RefreshCw;
  protected readonly plus = Plus;
  protected readonly minus = Minus;
  protected readonly fitIcon = Maximize;
  protected readonly describe = describeError;
  protected readonly time = formatDateTime;
  protected readonly origin = originOf;
  protected readonly types = DEVICE_TYPES;
  protected readonly deviceLabels = DEVICE_LABELS;
  protected readonly shapes = DEVICE_SHAPES;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly statusSymbols = STATUS_SYMBOLS;
  protected readonly statuses: readonly TopologyStatus[] = [
    'online',
    'warning',
    'offline',
    'unknown',
  ];
  protected readonly evidence = Object.entries(EVIDENCE_LABELS);
  protected readonly sources: readonly [SourceFilter, string][] = [
    ['all', 'alle'],
    ['combined', 'Nmap + Zabbix'],
    ['nmap', 'nur Nmap'],
    ['zabbix', 'nur Zabbix'],
  ];

  protected readonly search = signal('');
  protected readonly searchMiss = signal(false);
  protected readonly pendingTarget = signal<string | null>(null);
  protected readonly edgeLabel = signal('');
  protected readonly edgeNotes = signal('');
  protected readonly connectError = signal<string | null>(null);
  protected readonly confirmReset = signal(false);

  protected readonly scans = computed(() =>
    this.scanner.scans().filter((s) => s.status === 'finished' || s.status === 'stopped'),
  );
  protected readonly elements = computed(() => {
    const v = this.store.visible();
    return buildElements(v.nodes, v.edges, this.store.groupMode());
  });
  protected readonly listNodes = computed(() => {
    const nodes = this.store.visible().nodes;
    const t = this.search().trim();
    return (t ? searchNodes(nodes, t) : [...nodes]).sort((a, b) =>
      t ? 0 : a.label.localeCompare(b.label),
    );
  });
  protected readonly hint = computed(() => evidenceHint(this.store.graph()));
  protected readonly description = computed(() => {
    const g = this.store.graph();
    if (!g) return 'Netzwerk-Topologie';
    return (
      `Netzwerk-Topologie mit ${g.stats.nodeCount} Geräten und ${g.stats.edgeCount} belegten ` +
      'Verbindungen. Die Geräteliste daneben ist per Tastatur bedienbar.'
    );
  });
  protected readonly sourceText = computed(() => {
    const g = this.store.graph();
    if (!g) return '';
    const parts: string[] = [];
    if (g.scan) {
      parts.push(
        `Scan #${g.scan.id} ${g.scan.label}${g.scan.finishedAt ? ' · ' + this.time(g.scan.finishedAt) : ''}`,
      );
    }
    if (g.zabbix) {
      parts.push(
        `Zabbix ${g.zabbix.name} (${g.zabbix.live ? 'live' : 'zuletzt gespeicherter Stand'})` +
          (g.zabbix.error ? ` – ${g.zabbix.error}` : ''),
      );
    }
    return parts.join(' · ') || 'keine Datenquelle';
  });

  constructor() {
    void this.scanner.init();
    void this.monitoring.init();
    void this.store.load();
  }

  protected nameOf(key: string): string {
    return this.store.graph()?.nodes.find((n) => n.key === key)?.label ?? key;
  }

  protected pick(key: string | null): void {
    const from = this.store.connectFrom();
    if (from && key && key !== from) {
      this.edgeLabel.set('');
      this.edgeNotes.set('');
      this.connectError.set(null);
      this.pendingTarget.set(key);
      return;
    }
    this.store.select(key);
  }

  protected async connect(target: string): Promise<void> {
    const err = await this.store.connect(target, this.edgeLabel(), this.edgeNotes());
    if (err) {
      this.connectError.set(describeError(err));
      return;
    }
    this.pendingTarget.set(null);
  }

  protected cancelConnect(): void {
    if (this.pendingTarget()) return;
    this.store.cancelConnect();
  }

  protected jump(): void {
    this.searchMiss.set(!this.store.jumpToMatch(this.search()));
  }

  protected moved(positions: SavedPosition[]): void {
    void this.store.savePositions(positions);
  }

  protected async reset(): Promise<void> {
    this.confirmReset.set(false);
    await this.store.resetPositions();
  }

  protected pickScan(value: string): void {
    void this.store.load({ scanId: value ? Number(value) : null });
  }

  protected pickServer(value: string): void {
    void this.store.load({ zabbixServerId: value ? Number(value) : null });
  }

  protected setTypes(value: string): void {
    this.store.setFilter({ types: value ? [value as (typeof DEVICE_TYPES)[number]] : [] });
  }

  protected setStatus(value: string): void {
    this.store.setFilter({ statuses: value ? [value as TopologyStatus] : [] });
  }

  protected setSegment(value: string): void {
    this.store.setFilter({ segment: value === '*' ? null : value });
  }
}
