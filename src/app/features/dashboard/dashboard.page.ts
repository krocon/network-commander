import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  Columns2,
  Gauge,
  IconNode,
  Network,
  Radar,
  RefreshCw,
  X,
} from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { describeError } from '../../core/errors/app-error';
import { Severity } from '../../core/models/models';
import { WidgetPlacement } from '../../core/settings/settings.models';
import { SettingsService } from '../../core/settings/settings.service';
import { EventsStore } from '../../core/state/events.store';
import { ProcessStore } from '../../core/state/process.store';
import { ProjectsStore } from '../../core/state/projects.store';
import { SystemStore } from '../../core/state/system.store';
import { ToolsStore } from '../../core/state/tools.store';
import { Chart } from '../../shared/chart/chart';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge, StatusKind } from '../../shared/status-badge';
import { toolKind, toolState } from '../integrations/integrations-logic';
import { MonitoringStore } from '../monitoring/monitoring.store';
import {
  addWidget,
  availableWidgets,
  isDefault,
  moveBefore,
  moveWidget,
  removeWidget,
  resolveLayout,
  toggleSize,
  widget,
} from './dashboard-layout-logic';
import {
  FEED_KINDS,
  analysisLink,
  availabilitySpec,
  bandwidthSpec,
  distributionSpec,
  healthSpec,
  healthText,
  kpiView,
  performanceSpec,
  portsSpec,
  trafficSpec,
} from './dashboard-logic';
import { DashboardStore } from './dashboard.store';

interface QuickAction {
  readonly label: string;
  readonly icon: IconNode;
  readonly path: string;
  readonly query?: Record<string, string>;
}

const SEVERITY: Readonly<Record<Severity, StatusKind>> = {
  info: 'unknown',
  success: 'online',
  warning: 'warning',
  error: 'offline',
};

/** Snapshot refresh while the page is open. */
const REFRESH_MS = 60_000;

/**
 * The start page: KPIs, charts, activity, quick actions and recent analyses of the active project,
 * as widgets the user adds, removes, orders and resizes (mouse and keyboard). Every figure comes
 * from stored scans, tests, captures or Zabbix; without a source a widget says so.
 */
@Component({
  selector: 'app-dashboard-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, Icon, RouterLink, StatusBadge],
  host: { class: 'page' },
  template: `
    <header class="head">
      <h1>Dashboard</h1>
      <span class="dim">{{ projects.active()?.name ?? 'Standard' }}</span>
      @if (store.snapshot(); as s) {
        <span class="dim small">Stand {{ time(s.generatedAt) }}</span>
      }
      <span class="grow"></span>
      <button
        type="button"
        class="outline"
        [disabled]="store.loading()"
        (click)="reload()"
        aria-label="Dashboard neu laden"
      >
        <app-icon [icon]="refresh" [size]="14" />
      </button>
      <button
        type="button"
        [class.outline]="!editing()"
        [attr.aria-pressed]="editing()"
        (click)="editing.set(!editing())"
      >
        {{ editing() ? 'Fertig' : 'Dashboard anpassen' }}
      </button>
    </header>

    @if (!system.backendAvailable) {
      <p class="card notice" role="status">
        Die Oberfläche läuft ohne Desktop-Backend (im Browser). Werkzeuge, Prozesse und die
        Datenbank sind nur in der Tauri-App erreichbar: <code class="mono">pnpm tauri:dev</code>
      </p>
    }
    @if (store.error(); as e) {
      <p class="card error" role="alert">{{ describe(e) }}</p>
    }

    @if (editing()) {
      <section class="card catalog" aria-label="Widgets hinzufügen">
        <h2>Widgets hinzufügen</h2>
        @if (available().length === 0) {
          <p class="dim">Alle Widgets sind auf dem Dashboard.</p>
        }
        <ul>
          @for (w of available(); track w.id) {
            <li>
              <button type="button" class="outline" (click)="add(w.id)">
                + {{ w.label }} <span class="dim">({{ w.group }})</span>
              </button>
            </li>
          }
        </ul>
        <p class="dim">
          Ziehen mit der Maus oder mit den Pfeil-Knöpfen an jedem Widget verschieben.
          <button type="button" class="outline" (click)="resetLayout()">
            Standardlayout wiederherstellen
          </button>
        </p>
      </section>
    }

    <div class="grid" [class.editing]="editing()">
      @for (p of layout(); track p.id; let i = $index; let last = $last) {
        <section
          class="card widget"
          [class.wide]="p.size === 2"
          [class.drop]="dropTarget() === p.id"
          [attr.aria-label]="label(p.id)"
          [attr.draggable]="editing() ? 'true' : null"
          (dragstart)="dragStart($event, p.id)"
          (dragover)="dragOver($event, p.id)"
          (dragleave)="dropTarget.set(null)"
          (drop)="drop($event, p.id)"
          (dragend)="dragEnd()"
        >
          @if (editing()) {
            <div class="edit" role="group" [attr.aria-label]="'Widget ' + label(p.id)">
              <button
                type="button"
                [disabled]="i === 0"
                [attr.aria-label]="label(p.id) + ' nach vorne'"
                (click)="move(p.id, -1)"
              >
                <app-icon [icon]="up" [size]="12" />
              </button>
              <button
                type="button"
                [disabled]="last"
                [attr.aria-label]="label(p.id) + ' nach hinten'"
                (click)="move(p.id, 1)"
              >
                <app-icon [icon]="down" [size]="12" />
              </button>
              <button
                type="button"
                [attr.aria-label]="label(p.id) + (p.size === 1 ? ' breiter' : ' schmaler')"
                [attr.aria-pressed]="p.size === 2"
                (click)="resize(p.id)"
              >
                <app-icon [icon]="columns" [size]="12" />
              </button>
              <button
                type="button"
                [attr.aria-label]="label(p.id) + ' entfernen'"
                (click)="remove(p.id)"
              >
                <app-icon [icon]="close" [size]="12" />
              </button>
            </div>
          }
          @switch (kindOf(p.id)) {
            @case ('kpi') {
              @let k = kpi(p.id);
              <h2>{{ label(p.id) }}</h2>
              <strong class="value" [title]="k.source">{{ k.value }}</strong>
              @if (k.empty) {
                <a class="small" [routerLink]="k.route">{{ k.source }}</a>
              } @else {
                <span class="dim small source">{{ k.source }}</span>
              }
            }
            @case ('chart') {
              <h2>{{ label(p.id) }}</h2>
              @if (chart(p.id); as c) {
                @if (p.id === 'chart-health') {
                  <p class="score" [title]="health()">
                    <strong>{{ store.snapshot()?.networkHealth?.score }}</strong> / 100
                  </p>
                }
                <app-chart class="chart" [title]="label(p.id)" [spec]="c" />
              } @else {
                <p class="dim empty">
                  {{ emptyText(p.id) }}
                  <a [routerLink]="emptyRoute(p.id)">Zum Modul</a>
                </p>
              }
            }
            @case ('feed') {
              <h2>Activity Feed</h2>
              <div class="chips" role="group" aria-label="Ereignisse filtern">
                <button
                  type="button"
                  [attr.aria-pressed]="feedKind() === null"
                  (click)="feedKind.set(null)"
                >
                  alle
                </button>
                @for (f of feedKinds; track f[0]) {
                  <button
                    type="button"
                    [attr.aria-pressed]="feedKind() === f[0]"
                    (click)="feedKind.set(f[0])"
                  >
                    {{ f[1] }}
                  </button>
                }
              </div>
              @if (feed().length === 0) {
                <p class="dim">Noch keine Ereignisse dieser Art.</p>
              } @else {
                <ul class="feed">
                  @for (event of feed(); track event.id) {
                    <li>
                      <app-status-badge [kind]="severity[event.severity]">{{
                        event.title
                      }}</app-status-badge>
                      <span class="dim">{{ time(event.createdAt) }}</span>
                    </li>
                  }
                </ul>
              }
            }
            @case ('quick-actions') {
              <h2>Quick Actions</h2>
              <ul class="actions">
                @for (action of quick; track action.label) {
                  <li>
                    <button type="button" class="outline" (click)="go(action)">
                      <app-icon [icon]="action.icon" />
                      <span>{{ action.label }}</span>
                      <app-icon [icon]="arrow" [size]="14" />
                    </button>
                  </li>
                }
              </ul>
            }
            @case ('recent') {
              <h2>Zuletzt verwendete Analysen</h2>
              @if (store.snapshot()?.recentAnalyses?.length) {
                <ul class="recent">
                  @for (r of store.snapshot()!.recentAnalyses; track r.kind + r.id) {
                    <li>
                      <a
                        [routerLink]="link(r.kind, r.id).path"
                        [queryParams]="link(r.kind, r.id).query"
                      >
                        {{ r.title }}
                      </a>
                      <span class="dim small">{{ r.detail }} · {{ time(r.timestamp) }}</span>
                    </li>
                  }
                </ul>
              } @else {
                <p class="dim">Noch keine Scans, Mitschnitte oder Speed Tests in diesem Projekt.</p>
              }
            }
            @case ('tools') {
              <h2>Werkzeuge</h2>
              <div class="tiles">
                @for (tool of tools.tools(); track tool.id) {
                  <a class="tile" routerLink="/integrations">
                    <span>{{ tool.name }}</span>
                    <strong>{{ tool.version ?? '–' }}</strong>
                    <app-status-badge [kind]="toolKind(tool)">{{
                      toolState(tool)
                    }}</app-status-badge>
                  </a>
                } @empty {
                  <p class="dim">
                    {{
                      tools.busy() ? 'Werkzeuge werden geprüft …' : 'Werkzeuge noch nicht geprüft.'
                    }}
                  </p>
                }
                <a class="tile" routerLink="/integrations">
                  <span>Zabbix API</span>
                  <strong>{{ zabbixVersion() }}</strong>
                  <app-status-badge [kind]="zabbixKind()">{{ zabbixText() }}</app-status-badge>
                </a>
              </div>
              @if (store.snapshot()?.zabbixNote; as note) {
                <p class="dim small">{{ note }}</p>
              }
            }
            @case ('processes') {
              <h2>Prozesse</h2>
              <p class="figure">
                <strong>{{ processes.running().length }}</strong> laufend
                <span class="dim">· {{ processes.processes().length }} in der Liste</span>
              </p>
              <button type="button" class="outline" (click)="actions.run('TOGGLE_PROCESSES')">
                Prozesse anzeigen ({{ actions.shortcut('TOGGLE_PROCESSES') }})
              </button>
            }
          }
        </section>
      } @empty {
        <p class="card dim">
          Keine Widgets. Über „Dashboard anpassen“ hinzufügen oder das Standardlayout
          wiederherstellen.
        </p>
      }
    </div>
  `,
  styles: `
    .head {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 12px;
    }
    .grow {
      flex: 1;
    }
    .notice {
      margin: 0 0 14px;
      border-color: var(--warn);
    }
    .error {
      color: var(--danger);
    }
    .catalog {
      margin-bottom: 12px;
    }
    .catalog ul {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      align-items: stretch;
    }
    @media (max-width: 1100px) {
      .grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .widget {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .widget.wide {
      grid-column: span 2;
    }
    .grid.editing .widget {
      outline: 1px dashed var(--border);
      cursor: grab;
    }
    .widget.drop {
      outline: 2px solid var(--accent);
    }
    .edit {
      position: absolute;
      top: 6px;
      right: 6px;
      display: flex;
      gap: 2px;
    }
    .edit button {
      padding: 2px 4px;
    }
    h2 {
      margin: 0;
      font-size: 13px;
      color: var(--text-dim);
    }
    .value {
      font-size: 26px;
      font-weight: 600;
    }
    .small {
      font-size: 11px;
    }
    .source {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chart {
      height: 220px;
    }
    .score {
      margin: 0;
    }
    .score strong {
      font-size: 22px;
    }
    .empty {
      margin: 8px 0 0;
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin: 4px 0;
    }
    .chips button {
      font-size: 11px;
      padding: 1px 6px;
    }
    .chips button[aria-pressed='true'] {
      background: var(--row-selected);
    }
    .feed {
      max-height: 260px;
      overflow: auto;
    }
    .feed li,
    .recent li {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      padding: 5px 0;
      border-bottom: 1px solid var(--border);
    }
    .recent li {
      flex-direction: column;
      gap: 0;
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
    .actions button span {
      flex: 1;
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 8px;
    }
    .tile {
      display: grid;
      gap: 2px;
      padding: 8px;
      border: 1px solid var(--border);
      border-radius: 6px;
      color: inherit;
      text-decoration: none;
    }
    .tile:hover {
      background: var(--bg-hover);
    }
    .tile strong {
      font-size: 18px;
    }
    .figure {
      margin: 0 0 12px;
    }
    .figure strong {
      font-size: 28px;
      font-weight: 600;
    }
  `,
})
export class DashboardPage {
  protected readonly store = inject(DashboardStore);
  protected readonly projects = inject(ProjectsStore);
  protected readonly tools = inject(ToolsStore);
  protected readonly processes = inject(ProcessStore);
  protected readonly system = inject(SystemStore);
  protected readonly actions = inject(ActionService);
  protected readonly monitoring = inject(MonitoringStore);
  private readonly settings = inject(SettingsService);
  private readonly events = inject(EventsStore);
  private readonly router = inject(Router);

  protected readonly refresh = RefreshCw;
  protected readonly arrow = ArrowRight;
  protected readonly up = ArrowUp;
  protected readonly down = ArrowDown;
  protected readonly columns = Columns2;
  protected readonly close = X;
  protected readonly time = formatDateTime;
  protected readonly describe = describeError;
  protected readonly severity = SEVERITY;
  protected readonly toolKind = toolKind;
  protected readonly toolState = toolState;
  protected readonly feedKinds = FEED_KINDS;
  protected readonly link = analysisLink;
  protected readonly quick: readonly QuickAction[] = [
    { label: 'Start Packet Capture', icon: Activity, path: '/packet-analyzer' },
    { label: 'Scan Network', icon: Radar, path: '/network-scanner' },
    { label: 'Run Speed Test', icon: Gauge, path: '/speed-test' },
    { label: 'Open Network Topology', icon: Network, path: '/network-topology' },
    { label: 'View Alerts', icon: Bell, path: '/monitoring', query: { tab: 'alerts' } },
  ];

  protected readonly editing = signal(false);
  protected readonly dropTarget = signal<string | null>(null);
  protected readonly feedKind = signal<string | null>(null);
  private dragging: string | null = null;

  protected readonly layout = computed(() =>
    resolveLayout(this.settings.settings().dashboardLayout),
  );
  protected readonly available = computed(() => availableWidgets(this.layout()));
  protected readonly feed = computed(() => {
    const kind = this.feedKind();
    const all = this.events.events();
    return (kind ? all.filter((e) => e.kind === kind) : all).slice(0, 12);
  });
  protected readonly health = computed(() => {
    const h = this.store.snapshot()?.networkHealth;
    return h ? healthText(h) : '';
  });
  protected readonly zabbixVersion = computed(
    () => this.monitoring.connected()[0]?.lastVersion ?? '–',
  );
  protected readonly zabbixKind = computed(() => {
    const servers = this.monitoring.servers();
    if (servers.length === 0) return 'unknown' as const;
    return this.monitoring.connected().length === servers.length
      ? ('online' as const)
      : ('warning' as const);
  });
  protected readonly zabbixText = computed(() => {
    const servers = this.monitoring.servers();
    if (servers.length === 0) return 'nicht eingerichtet';
    return `${this.monitoring.connected().length} von ${servers.length} verbunden`;
  });

  constructor() {
    void this.monitoring.init();
    void this.projects.init();
    // load for the active project, again on each switch
    effect(() => {
      this.projects.revision();
      const id = this.projects.activeId();
      untracked(() => void this.store.load(id));
    });
    const timer = setInterval(() => this.reload(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected reload(): void {
    void this.store.load(this.projects.activeId());
  }

  protected label(id: string): string {
    return widget(id)?.label ?? id;
  }

  protected kindOf(id: string): string {
    if (id.startsWith('kpi-')) return 'kpi';
    if (id.startsWith('chart-')) return 'chart';
    return id;
  }

  protected kpi(id: string) {
    return kpiView(id, this.store.snapshot()?.kpis ?? null);
  }

  protected chart(id: string) {
    const s = this.store.snapshot();
    if (!s) return null;
    switch (id) {
      case 'chart-traffic':
        return s.networkTraffic.length ? trafficSpec(s.networkTraffic) : null;
      case 'chart-bandwidth':
        return s.bandwidthHistory.length ? bandwidthSpec(s.bandwidthHistory) : null;
      case 'chart-availability':
        return s.deviceAvailability.length ? availabilitySpec(s.deviceAvailability) : null;
      case 'chart-protocols':
        return s.protocolDistribution.length
          ? distributionSpec(s.protocolDistribution, 'Pakete')
          : null;
      case 'chart-ports':
        return s.openPortsDistribution.length ? portsSpec(s.openPortsDistribution) : null;
      case 'chart-health':
        return s.networkHealth.score !== null ? healthSpec(s.networkHealth) : null;
      case 'chart-performance':
        return s.performanceHistory.length ? performanceSpec(s.performanceHistory) : null;
      default:
        return null;
    }
  }

  protected emptyText(id: string): string {
    switch (id) {
      case 'chart-traffic':
        return 'Keine Daten: kein verbundener Zabbix-Server mit Interface-Traffic.';
      case 'chart-bandwidth':
      case 'chart-performance':
        return 'Keine Daten: noch kein Speed Test in diesem Projekt.';
      case 'chart-availability':
      case 'chart-ports':
        return 'Keine Daten: noch kein Nmap-Scan in diesem Projekt.';
      case 'chart-protocols':
        return 'Keine Daten: noch kein Mitschnitt in diesem Projekt.';
      default:
        return 'Keine Daten: es braucht einen Scan, Zabbix oder einen UDP-Speed-Test.';
    }
  }

  protected emptyRoute(id: string): string {
    switch (id) {
      case 'chart-traffic':
        return '/monitoring';
      case 'chart-bandwidth':
      case 'chart-performance':
        return '/speed-test';
      case 'chart-protocols':
        return '/packet-analyzer';
      default:
        return '/network-scanner';
    }
  }

  protected go(action: QuickAction): void {
    void this.router.navigate([action.path], { queryParams: action.query ?? {} });
  }

  private store_(layout: WidgetPlacement[]): void {
    this.settings.update({ dashboardLayout: isDefault(layout) ? null : layout });
  }

  protected add(id: string): void {
    this.store_(addWidget(this.layout(), id));
  }

  protected remove(id: string): void {
    this.store_(removeWidget(this.layout(), id));
  }

  protected move(id: string, step: -1 | 1): void {
    this.store_(moveWidget(this.layout(), id, step));
  }

  protected resize(id: string): void {
    this.store_(toggleSize(this.layout(), id));
  }

  protected resetLayout(): void {
    this.settings.update({ dashboardLayout: null });
  }

  protected dragStart(event: DragEvent, id: string): void {
    if (!this.editing()) return;
    this.dragging = id;
    event.dataTransfer?.setData('text/plain', id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  protected dragOver(event: DragEvent, id: string): void {
    if (!this.dragging || this.dragging === id) return;
    event.preventDefault();
    this.dropTarget.set(id);
  }

  protected drop(event: DragEvent, id: string): void {
    event.preventDefault();
    if (this.dragging) this.store_(moveBefore(this.layout(), this.dragging, id));
    this.dragEnd();
  }

  protected dragEnd(): void {
    this.dragging = null;
    this.dropTarget.set(null);
  }
}
