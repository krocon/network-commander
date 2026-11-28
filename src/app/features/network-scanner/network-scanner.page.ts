import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ChevronDown, ChevronUp, RotateCcw, Trash2 } from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { describeError } from '../../core/errors/app-error';
import { ProcessProgress } from '../../core/models/models';
import { ServiceCategory } from '../../core/models/scanner.models';
import { ToolsStore } from '../../core/state/tools.store';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { DataColumn, DataTable, TableMenuAction, TableMenuItem } from '../../shared/data-table';
import { formatDateTime, formatDuration } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import { HostDetail } from './host-detail';
import { ScanDiffView } from './scan-diff';
import { ScanConfig } from './scan-config';
import {
  CATEGORY_LABEL,
  HostRow,
  categoryCounts,
  formOf,
  hostRows,
  isPrivilegeError,
  scanStatusKind,
  scanStatusText,
} from './scanner-logic';
import { NetworkScannerStore } from './scanner.store';

const CATEGORIES: readonly ServiceCategory[] = [
  'web',
  'ssh',
  'database',
  'ftpMail',
  'sslTls',
  'other',
];

/**
 * Network Scanner: Nmap configurator on top, the hosts of the open scan below, the chosen host on
 * the right. Scans run in the backend; leaving the page does not stop them.
 */
@Component({
  selector: 'app-network-scanner-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ConfirmDialog,
    DataTable,
    HostDetail,
    Icon,
    RouterLink,
    ScanConfig,
    ScanDiffView,
    StatusBadge,
  ],
  host: { class: 'scanner' },
  template: `
    <div class="main page">
      <header>
        <h1>Network Scanner</h1>
        @if (nmap(); as tool) {
          <app-status-badge [kind]="tool.available ? 'online' : 'offline'">
            Nmap {{ tool.available ? (tool.version ?? '') : 'nicht gefunden' }}
          </app-status-badge>
        }
        <span class="grow"></span>
        <button
          type="button"
          class="outline"
          [attr.aria-expanded]="configOpen()"
          aria-controls="scan-config"
          (click)="configOpen.set(!configOpen())"
        >
          <app-icon [icon]="configOpen() ? icons.up : icons.down" [size]="14" /> Konfigurator
        </button>
      </header>

      @if (tools.detected() && !nmapAvailable()) {
        <section class="card missing" role="status">
          <h2>Nmap fehlt</h2>
          <p>
            Der Network Scanner braucht Nmap. Es wurde weder im <code>PATH</code> noch in den
            üblichen Ordnern gefunden.
            <a routerLink="/integrations">Tools &amp; Integrations</a> zeigt, wie es sich einrichten
            lässt, und erlaubt einen eigenen Pfad.
          </p>
        </section>
      }

      @if (configOpen()) {
        <section id="scan-config" class="card config" aria-label="Konfigurator">
          <app-scan-config #config [available]="nmapAvailable()" />
        </section>
      }

      @if (store.error(); as error) {
        <div class="card error" role="alert">
          <p>{{ describe(error) }}</p>
        </div>
      }

      <section class="results" aria-label="Ergebnisse">
        <div class="bar">
          <label class="history">
            <span class="dim">Scan</span>
            <select
              [value]="store.activeScanId() ?? ''"
              (change)="open($any($event.target).value)"
              [disabled]="store.scans().length === 0"
            >
              @for (scan of store.scans(); track scan.id) {
                <option [value]="scan.id" [selected]="scan.id === store.activeScanId()">
                  {{ time(scan.startedAt) }} · {{ scan.label }} · {{ statusText(scan.status) }}
                </option>
              } @empty {
                <option value="">Noch kein Scan</option>
              }
            </select>
          </label>
          @if (store.activeScan(); as scan) {
            <app-status-badge [kind]="statusKind(scan.status)">
              {{ statusText(scan.status) }}
              @if (scan.status === 'running') {
                {{ progressText(scan.progress) }}
              }
            </app-status-badge>
            <button
              type="button"
              class="outline"
              title="Optionen in den Konfigurator übernehmen"
              (click)="reuse()"
            >
              <app-icon [icon]="icons.again" [size]="14" /> Optionen übernehmen
            </button>
            <button
              type="button"
              class="outline"
              [disabled]="scan.status === 'running'"
              (click)="deleting.set(scan.id)"
            >
              <app-icon [icon]="icons.trash" [size]="14" /> Löschen
            </button>
          }
          <button
            type="button"
            class="outline"
            [attr.aria-pressed]="comparing()"
            [disabled]="store.scans().length < 2"
            (click)="comparing.set(!comparing())"
          >
            Scans vergleichen
          </button>
        </div>

        @if (comparing()) {
          <app-scan-diff class="diff" />
        } @else if (store.activeScan(); as scan) {
          @if (scan.status === 'running') {
            <div
              class="progress"
              role="progressbar"
              aria-label="Fortschritt des Scans"
              [attr.aria-valuenow]="scan.progress?.percent ?? null"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <i
                [style.width.%]="scan.progress?.percent ?? 0"
                [class.indeterminate]="!scan.progress || scan.progress.percent === null"
              ></i>
            </div>
          }
          <dl class="figures">
            <div>
              <dt>Adressen</dt>
              <dd>{{ scan.hostCount || '–' }}</dd>
            </div>
            <div>
              <dt>Online</dt>
              <dd>{{ scan.onlineCount }}</dd>
            </div>
            <div>
              <dt>Offene Ports</dt>
              <dd>{{ scan.openPortCount }}</dd>
            </div>
            <div>
              <dt>Dauer</dt>
              <dd>{{ scan.finishedAt ? duration(scan.finishedAt - scan.startedAt) : '–' }}</dd>
            </div>
            <div class="cmd">
              <dt>Befehl</dt>
              <dd class="mono" [title]="scan.commandLine">{{ scan.commandLine }}</dd>
            </div>
          </dl>
          @if (scan.error; as message) {
            <div class="card error" role="alert">
              <p>{{ message }}</p>
              @if (privilegeError(message)) {
                <button type="button" class="outline" (click)="useConnect()">
                  Mit TCP Connect (-sT) erneut konfigurieren
                </button>
              }
            </div>
          }
          <div class="filters" role="group" aria-label="Hosts filtern">
            <label>
              <span class="dim">Status</span>
              <select
                [value]="store.filter().status"
                (change)="store.setFilter({ status: $any($event.target).value })"
              >
                <option value="all">alle</option>
                <option value="up">online</option>
                <option value="down">offline</option>
              </select>
            </label>
            <label class="check">
              <input
                type="checkbox"
                [checked]="store.filter().openOnly"
                (change)="store.setFilter({ openOnly: $any($event.target).checked })"
              />
              nur mit offenen Ports
            </label>
            <span class="dim">Dienste:</span>
            <button
              type="button"
              class="chip"
              [attr.aria-pressed]="store.filter().category === 'all'"
              (click)="store.setFilter({ category: 'all' })"
            >
              alle
            </button>
            @for (c of categories; track c) {
              <button
                type="button"
                class="chip"
                [attr.aria-pressed]="store.filter().category === c"
                [disabled]="counts()[c] === 0"
                (click)="store.setFilter({ category: c })"
              >
                {{ categoryLabel[c] }} {{ counts()[c] }}
              </button>
            }
          </div>
          @if (scan.status === 'running') {
            <p class="dim live" role="status">
              @if (store.hosts().length === 0) {
                Noch kein Gerät gemeldet. Nmap meldet Geräte, sobald es sie gefunden hat; Ports und
                Dienste folgen, wenn ein Gerät fertig geprüft ist.
              } @else {
                Zwischenstand: {{ store.hosts().length }} Geräte gefunden. Ports und Dienste kommen
                hinzu, sobald ein Gerät fertig geprüft ist.
              }
            </p>
          }
          <app-data-table
            class="table"
            label="Hosts"
            selection="multi"
            [toolbar]="true"
            [rows]="rows()"
            [columns]="columns"
            [menuItems]="menu"
            (rowClicked)="store.selectHost($event.id)"
            (menuAction)="onMenu($event)"
          />
        } @else if (store.loaded()) {
          <p class="card dim empty">
            Noch kein Scan gespeichert. Ziele eintragen, bestätigen, dass sie gescannt werden
            dürfen, und „Scan starten“.
          </p>
        }
      </section>
    </div>

    @if (store.selectedHost(); as host) {
      <app-host-detail class="detail" [host]="host" (closed)="store.selectHost(null)" />
    }

    @if (deleting(); as id) {
      <app-confirm-dialog
        title="Scan löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="remove(id)"
        (cancelled)="deleting.set(null)"
      >
        <p>
          Der Scan mit allen Hosts, Ports und dem Roh-XML wird endgültig aus der Datenbank entfernt.
        </p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    :host {
      display: flex;
      height: 100%;
      min-width: 0;
    }
    .main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .detail {
      width: 380px;
      flex: none;
    }
    .config,
    .missing,
    .error {
      margin-bottom: 12px;
    }
    .error {
      border-color: var(--danger);
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .error p {
      flex: 1;
      margin: 0;
      color: var(--danger);
      white-space: pre-wrap;
    }
    .missing p {
      margin: 0;
    }
    .results {
      flex: 1;
      min-height: 320px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .live {
      margin: 0;
    }
    .bar,
    .filters {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .bar button,
    header button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .history {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .history select {
      min-width: 0;
      flex: 1;
      max-width: 560px;
    }
    .progress {
      height: 4px;
      background: var(--bg-raised);
      border-radius: 2px;
      overflow: hidden;
    }
    .progress i {
      display: block;
      height: 100%;
      background: var(--accent);
      transition: width 0.4s;
    }
    .progress i.indeterminate {
      width: 30% !important;
      animation: slide 1.4s ease-in-out infinite;
    }
    @keyframes slide {
      from {
        transform: translateX(-100%);
      }
      to {
        transform: translateX(340%);
      }
    }
    .figures {
      display: flex;
      gap: 22px;
      margin: 0;
      min-width: 0;
    }
    .figures div {
      display: grid;
    }
    .figures dt {
      color: var(--text-dim);
      font-size: 11px;
    }
    .figures dd {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
    }
    .figures .cmd {
      min-width: 0;
      flex: 1;
    }
    .figures .cmd dd {
      font-size: 12px;
      font-weight: normal;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .filters label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .diff {
      flex: 1;
    }
    .table {
      flex: 1;
      min-height: 220px;
    }
    .empty {
      margin: 0;
    }
  `,
})
export class NetworkScannerPage {
  protected readonly store = inject(NetworkScannerStore);
  protected readonly tools = inject(ToolsStore);
  private readonly actions = inject(ActionService);
  private readonly config = viewChild<ScanConfig>('config');

  protected readonly icons = {
    trash: Trash2,
    again: RotateCcw,
    up: ChevronUp,
    down: ChevronDown,
  };
  protected readonly time = formatDateTime;
  protected readonly duration = formatDuration;
  protected readonly describe = describeError;
  protected readonly statusText = scanStatusText;
  protected readonly statusKind = scanStatusKind;
  protected readonly privilegeError = isPrivilegeError;
  protected readonly categories = CATEGORIES;
  protected readonly categoryLabel = CATEGORY_LABEL;
  protected readonly configOpen = signal(true);
  protected readonly deleting = signal<number | null>(null);
  /** The results show the comparison of two scans instead of the hosts. */
  protected readonly comparing = signal(false);

  protected readonly nmap = computed(() => this.tools.tool('nmap'));
  protected readonly nmapAvailable = computed(() => this.tools.isAvailable('nmap'));
  protected readonly rows = computed(() => hostRows(this.store.filteredHosts()));
  protected readonly counts = computed(() => categoryCounts(this.store.hosts()));
  protected readonly columns: readonly DataColumn<HostRow>[] = [
    { property: 'ip', label: 'IP Address', width: 130 },
    { property: 'hostname', label: 'Hostname', width: 160 },
    { property: 'status', label: 'Status', width: 70 },
    { property: 'mac', label: 'MAC Address', width: 140 },
    { property: 'vendor', label: 'Vendor', width: 140 },
    { property: 'os', label: 'Operating System', width: 170 },
    { property: 'device', label: 'Gerätetyp', width: 120, hidden: true },
    { property: 'openPorts', label: 'Open Ports', width: 80 },
    { property: 'services', label: 'Detected Services' },
    { property: 'segment', label: 'Segment', width: 130, hidden: true },
    { property: 'lastScan', label: 'Last Scan', width: 130 },
  ];
  protected readonly menu: readonly TableMenuItem[] = [
    { id: 'details', label: 'Details anzeigen', needsRows: true },
    { id: 'rescan', label: 'Ausgewählte erneut scannen', needsRows: true },
  ];

  constructor() {
    // `?scan=12&host=34` (from the topology) opens that scan and host
    const route = inject(ActivatedRoute);
    const destroy = inject(DestroyRef);
    void this.store.init().then(() => {
      const sub = route.queryParamMap.subscribe(async (params) => {
        const scan = Number(params.get('scan'));
        const host = Number(params.get('host'));
        if (!Number.isInteger(scan) || scan <= 0) return;
        if (this.store.activeScanId() !== scan) await this.store.open(scan);
        if (Number.isInteger(host) && host > 0) this.store.selectHost(host);
      });
      destroy.onDestroy(() => sub.unsubscribe());
    });
    const off = this.actions.register({
      SCANNER_START: () => {
        this.configOpen.set(true);
        setTimeout(() => this.config()?.requestStart());
      },
    });
    inject(DestroyRef).onDestroy(off);
  }

  protected progressText(p: ProcessProgress | null): string {
    if (!p) return '';
    const percent = p.percent === null ? '' : ` ${Math.round(p.percent)} %`;
    return `${p.message ?? ''}${percent}`.trim();
  }

  protected open(value: string): void {
    const id = Number(value);
    if (Number.isFinite(id) && id > 0) void this.store.open(id);
  }

  protected reuse(): void {
    const scan = this.store.activeScan();
    if (!scan) return;
    this.store.form.set(formOf(scan.request));
    this.configOpen.set(true);
  }

  protected useConnect(): void {
    this.reuse();
    this.store.form.update((f) => ({
      ...f,
      scanType: 'tcpConnect',
      osDetection: false,
      traceroute: false,
    }));
  }

  protected onMenu(action: TableMenuAction<HostRow>): void {
    if (action.id === 'details') this.store.selectHost(action.rows[0]?.id ?? null);
    if (action.id === 'rescan') {
      const scan = this.store.activeScan();
      const targets = action.rows.map((r) => r.ip).filter((ip) => ip !== '–');
      if (!scan || targets.length === 0) return;
      this.store.form.set({ ...formOf(scan.request), targets: targets.join(' ') });
      this.configOpen.set(true);
    }
  }

  protected async remove(id: number): Promise<void> {
    this.deleting.set(null);
    await this.store.remove(id);
  }
}
