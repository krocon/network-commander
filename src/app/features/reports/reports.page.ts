import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { describeError } from '../../core/errors/app-error';
import {
  ChartImage,
  HistoryKind,
  ReportFormat,
  ReportSpec,
  ReportSummary,
} from '../../core/models/reports.models';
import { ProjectsStore } from '../../core/state/projects.store';
import { Chart } from '../../shared/chart/chart';
import { renderChartPng } from '../../shared/chart/print';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { DataColumn, DataTable, TableMenuAction, TableMenuItem } from '../../shared/data-table';
import { formatBitrate, formatDateTime } from '../../shared/format';
import { MonitoringStore } from '../monitoring/monitoring.store';
import { ScanDiffView } from '../network-scanner/scan-diff';
import { NetworkScannerStore } from '../network-scanner/scanner.store';
import { CompareTab } from '../speed-test/compare-tab';
import { SpeedTestStore } from '../speed-test/speed-test.store';
import {
  CHANGE_LABEL,
  FORMATS,
  HISTORY_KINDS,
  HistoryRow,
  PERIODS,
  Period,
  evolutionSpec,
  formatSize,
  historyRows,
  openLink,
  periodRange,
  reportProblem,
} from './reports-logic';
import { PAGE_SIZE, ReportsStore } from './reports.store';

type Tab = 'history' | 'compare' | 'reports';

/**
 * Reports & History: one timeline over scans, captures, speed tests, monitoring snapshots, alerts
 * and network changes; comparisons and the network evolution; reports in PDF, CSV, JSON, XML or
 * PCAPNG (the backend asks where to save, offline).
 */
@Component({
  selector: 'app-reports-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, CompareTab, ConfirmDialog, DataTable, RouterLink, ScanDiffView],
  host: { class: 'page' },
  template: `
    <header class="head">
      <h1>Reports &amp; History</h1>
      <span class="dim">{{ projects.active()?.name ?? 'Standard' }}</span>
      <span class="grow"></span>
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
    </header>
    @if (store.error(); as e) {
      <p class="card error" role="alert">{{ describe(e) }}</p>
    }

    @switch (tab()) {
      @case ('history') {
        <section class="card filters" aria-label="Historie filtern">
          <div class="chips" role="group" aria-label="Arten">
            <button
              type="button"
              [attr.aria-pressed]="store.filter().kinds.length === 0"
              (click)="store.loadHistory({ kinds: [] })"
            >
              alle
            </button>
            @for (k of kinds; track k[0]) {
              <button
                type="button"
                [attr.aria-pressed]="store.filter().kinds.includes(k[0])"
                (click)="toggleKind(k[0])"
              >
                {{ k[1] }} <span class="dim">{{ count(k[0]) }}</span>
              </button>
            }
          </div>
          <div class="row">
            <label
              ><span class="dim">Zeitraum</span>
              <select (change)="setPeriod($any($event.target).value)">
                @for (p of periods; track p[0]) {
                  <option [value]="p[0]" [selected]="period() === p[0]">{{ p[1] }}</option>
                }
              </select>
            </label>
            <label class="search"
              ><span class="dim">Suche</span>
              <input
                type="search"
                placeholder="Titel, Adresse, Detail"
                [value]="store.filter().search"
                (change)="store.loadHistory({ search: $any($event.target).value })"
              />
            </label>
            <span class="grow"></span>
            @if (monitoring.servers().length) {
              <label
                ><span class="dim">Zabbix-Server</span>
                <select (change)="snapServer.set(+$any($event.target).value)">
                  @for (z of monitoring.servers(); track z.id) {
                    <option [value]="z.id" [selected]="snapServer() === z.id">{{ z.name }}</option>
                  }
                </select>
              </label>
              <button type="button" class="outline" (click)="snapshot()">
                Monitoring-Snapshot jetzt speichern
              </button>
            }
          </div>
          @if (snapMessage(); as m) {
            <p class="dim" role="status">{{ m }}</p>
          }
        </section>
        <app-data-table
          class="table"
          label="Historie"
          [toolbar]="true"
          selection="multi"
          [rows]="rows()"
          [columns]="columns"
          [menuItems]="menu"
          (rowClicked)="open($event)"
          (menuAction)="action($event)"
        />
        @if (store.page(); as p) {
          <p class="dim small pager">
            {{ p.items.length }} von {{ p.total }} Einträgen
            @if (store.filter().offset > 0) {
              <button type="button" class="outline" (click)="pageBy(-1)">Zurück</button>
            }
            @if (store.filter().offset + p.items.length < p.total) {
              <button type="button" class="outline" (click)="pageBy(1)">Weiter</button>
            }
          </p>
        }
      }

      @case ('compare') {
        <section class="card" aria-labelledby="scan-ab">
          <h2 id="scan-ab">Scan A gegen Scan B</h2>
          <app-scan-diff [pair]="scanPair()" />
        </section>
        <app-compare-tab />
        <section class="card" aria-labelledby="evo">
          <h2 id="evo">Netzwerkentwicklung</h2>
          <label
            ><span class="dim">Zeitraum</span>
            <select (change)="setEvolutionPeriod($any($event.target).value)">
              @for (p of periods; track p[0]) {
                <option [value]="p[0]" [selected]="evoPeriod() === p[0]">{{ p[1] }}</option>
              }
            </select>
          </label>
          @if (store.evolution(); as e) {
            @if (e.points.length === 0) {
              <p class="dim">
                Keine abgeschlossenen Scans im Zeitraum.
                <a routerLink="/network-scanner">Zum Network Scanner</a>
              </p>
            } @else {
              <app-chart
                class="chart"
                title="Geräte und offene Ports je Scan"
                [spec]="evoSpec()!"
              />
              <p>
                {{ e.devicesAdded }} neue und {{ e.devicesRemoved }} verschwundene Geräte ·
                {{ e.portsOpened }} geöffnete, {{ e.portsClosed }} geschlossene Ports ·
                {{ e.servicesChanged }} geänderte Dienste
              </p>
              <table class="changes">
                <thead>
                  <tr>
                    <th scope="col">Zeit</th>
                    <th scope="col">Änderung</th>
                    <th scope="col">Adresse</th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  @for (c of e.changes.slice(0, 200); track c.id) {
                    <tr>
                      <td>{{ time(c.detectedAt) }}</td>
                      <td>{{ changeLabel[c.changeKind] }}</td>
                      <td class="mono">
                        {{ c.hostIp }}{{ c.hostname ? ' (' + c.hostname + ')' : '' }}
                      </td>
                      <td>{{ c.detail }}</td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          }
        </section>
      }

      @case ('reports') {
        <section class="card form" aria-labelledby="new-report">
          <h2 id="new-report">Neuer Report</h2>
          <div class="grid">
            <label
              ><span class="dim">Titel</span>
              <input
                type="text"
                maxlength="200"
                [value]="spec().title"
                (input)="set({ title: $any($event.target).value })"
            /></label>
            <label
              ><span class="dim">Zeitraum</span>
              <select (change)="setReportPeriod($any($event.target).value)">
                @for (p of periods; track p[0]) {
                  <option [value]="p[0]" [selected]="reportPeriod() === p[0]">{{ p[1] }}</option>
                }
              </select>
            </label>
            <fieldset>
              <legend class="dim">Format</legend>
              @for (f of formats; track f[0]) {
                <label class="inline"
                  ><input
                    type="radio"
                    name="report-format"
                    [checked]="spec().format === f[0]"
                    (change)="set({ format: f[0] })"
                  />{{ f[1] }}</label
                >
              }
            </fieldset>
            <fieldset>
              <legend class="dim">Enthaltene Daten (keine Auswahl: alle)</legend>
              @for (k of kinds; track k[0]) {
                <label class="inline"
                  ><input
                    type="checkbox"
                    [checked]="spec().kinds.includes(k[0])"
                    (change)="toggleReportKind(k[0], $any($event.target).checked)"
                  />{{ k[1] }}</label
                >
              }
            </fieldset>
            <label
              ><span class="dim">Scans (keine Auswahl: alle im Zeitraum)</span>
              <select multiple size="4" (change)="pickMany('scanIds', $event)">
                @for (s of finishedScans(); track s.id) {
                  <option [value]="s.id" [selected]="spec().scanIds.includes(s.id)">
                    #{{ s.id }} {{ s.label }} · {{ time(s.startedAt) }}
                  </option>
                }
              </select>
            </label>
            <label
              ><span class="dim">Speed Tests</span>
              <select multiple size="4" (change)="pickMany('testIds', $event)">
                @for (t of finishedTests(); track t.id) {
                  <option [value]="t.id" [selected]="spec().testIds.includes(t.id)">
                    #{{ t.id }} {{ t.label }} · {{ time(t.startedAt) }}
                  </option>
                }
              </select>
            </label>
            <label
              ><span class="dim">Mitschnitte (für PCAPNG genau einer)</span>
              <select multiple size="4" (change)="pickMany('captureIds', $event)">
                @for (c of captures(); track c.id) {
                  <option
                    [value]="c.id"
                    [selected]="spec().captureIds.includes(c.id)"
                    [disabled]="c.fileMissing"
                  >
                    #{{ c.id }} {{ c.title }}{{ c.fileMissing ? ' (Datei fehlt)' : '' }}
                  </option>
                }
              </select>
            </label>
            <label
              ><span class="dim">Scan-Vergleich (A → B)</span>
              <span class="pair">
                <select (change)="setCompare('compareScans', 0, $any($event.target).value)">
                  <option value="">–</option>
                  @for (s of finishedScans(); track s.id) {
                    <option [value]="s.id">#{{ s.id }} {{ s.label }}</option>
                  }
                </select>
                <select (change)="setCompare('compareScans', 1, $any($event.target).value)">
                  <option value="">–</option>
                  @for (s of finishedScans(); track s.id) {
                    <option [value]="s.id">#{{ s.id }} {{ s.label }}</option>
                  }
                </select>
              </span>
            </label>
            <label
              ><span class="dim">Test-Vergleich (A → B)</span>
              <span class="pair">
                <select (change)="setCompare('compareTests', 0, $any($event.target).value)">
                  <option value="">–</option>
                  @for (t of finishedTests(); track t.id) {
                    <option [value]="t.id">#{{ t.id }} {{ t.label }}</option>
                  }
                </select>
                <select (change)="setCompare('compareTests', 1, $any($event.target).value)">
                  <option value="">–</option>
                  @for (t of finishedTests(); track t.id) {
                    <option [value]="t.id">#{{ t.id }} {{ t.label }}</option>
                  }
                </select>
              </span>
            </label>
          </div>
          <div class="actions">
            <button type="button" [disabled]="store.busy() || !!problem()" (click)="create()">
              {{ store.busy() ? 'Wird erstellt …' : 'Report erstellen …' }}
            </button>
            @if (problem(); as p) {
              <span class="dim">{{ p }}</span>
            } @else if (spec().format === 'pdf') {
              <span class="dim">Diagramme werden in heller Druckfarbe eingebettet.</span>
            }
          </div>
          @if (createMessage(); as m) {
            <p role="status">{{ m }}</p>
          }
        </section>

        <section class="card" aria-labelledby="made">
          <h2 id="made">Erstellte Reports</h2>
          @if (store.reports().length === 0) {
            <p class="dim">Noch keine Reports in diesem Projekt.</p>
          } @else {
            <table class="changes">
              <thead>
                <tr>
                  <th scope="col">Titel</th>
                  <th scope="col">Format</th>
                  <th scope="col">Erstellt</th>
                  <th scope="col">Größe</th>
                  <th scope="col"><span class="sr-only">Aktionen</span></th>
                </tr>
              </thead>
              <tbody>
                @for (r of store.reports(); track r.id) {
                  <tr>
                    <td>{{ r.title }}</td>
                    <td>{{ r.format.toUpperCase() }}</td>
                    <td>{{ time(r.createdAt) }}</td>
                    <td>{{ r.fileMissing ? 'Datei nicht mehr vorhanden' : size(r.fileSize) }}</td>
                    <td class="row-actions">
                      <button
                        type="button"
                        class="outline"
                        [disabled]="r.fileMissing"
                        (click)="store.reveal(r.id)"
                      >
                        Ordner öffnen
                      </button>
                      <button type="button" class="outline" (click)="again(r)">
                        Erneut exportieren
                      </button>
                      <button type="button" class="outline" (click)="deleting.set(r)">
                        Löschen
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
        </section>
      }
    }

    @if (deleting(); as r) {
      <app-confirm-dialog
        [title]="'Report „' + r.title + '“ aus der Liste löschen?'"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="remove(r)"
        (cancelled)="deleting.set(null)"
      >
        <p>Der Eintrag wird gelöscht; die exportierte Datei bleibt, wo sie gespeichert wurde.</p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .grow {
      flex: 1;
    }
    .tabs {
      display: flex;
      gap: 4px;
    }
    .tabs button[aria-selected='true'],
    .chips button[aria-pressed='true'] {
      background: var(--row-selected);
    }
    .error {
      color: var(--danger);
    }
    .filters,
    .form {
      display: grid;
      gap: 8px;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .row {
      display: flex;
      align-items: end;
      gap: 10px;
      flex-wrap: wrap;
    }
    label {
      display: grid;
      gap: 2px;
    }
    label.inline {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-right: 10px;
    }
    .search input {
      width: 260px;
    }
    .table {
      min-height: 360px;
      flex: 1;
    }
    .pager {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .small {
      font-size: 11px;
    }
    .chart {
      height: 280px;
    }
    .changes {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    .changes th,
    .changes td {
      text-align: left;
      padding: 4px 6px;
      border-bottom: 1px solid var(--border);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    fieldset {
      border: 1px solid var(--border);
      border-radius: 6px;
    }
    .pair {
      display: flex;
      gap: 6px;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .row-actions {
      display: flex;
      gap: 4px;
      justify-content: flex-end;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
  `,
})
export class ReportsPage {
  protected readonly store = inject(ReportsStore);
  protected readonly projects = inject(ProjectsStore);
  protected readonly monitoring = inject(MonitoringStore);
  private readonly scanner = inject(NetworkScannerStore);
  private readonly speed = inject(SpeedTestStore);
  private readonly router = inject(Router);

  protected readonly describe = describeError;
  protected readonly time = formatDateTime;
  protected readonly size = formatSize;
  protected readonly kinds = HISTORY_KINDS;
  protected readonly periods = PERIODS;
  protected readonly formats = FORMATS;
  protected readonly changeLabel = CHANGE_LABEL;
  protected readonly tabs: readonly { id: Tab; label: string }[] = [
    { id: 'history', label: 'Historie' },
    { id: 'compare', label: 'Vergleiche & Entwicklung' },
    { id: 'reports', label: 'Reports & Export' },
  ];
  protected readonly columns: readonly DataColumn<HistoryRow>[] = [
    { property: 'kind', label: 'Art', width: 150 },
    { property: 'title', label: 'Titel', width: 260 },
    { property: 'detail', label: 'Detail' },
    { property: 'when', label: 'Zeit', width: 150 },
  ];
  protected readonly menu: readonly TableMenuItem[] = [
    { id: 'open', label: 'Im Ursprungsmodul öffnen', needsRows: true },
    { id: 'compare', label: 'Zwei Scans vergleichen', needsRows: true },
    { id: 'export', label: 'Als Report exportieren', needsRows: true },
    { id: 'delete', label: 'Monitoring-Snapshot löschen', needsRows: true },
  ];

  protected readonly tab = signal<Tab>('history');
  protected readonly period = signal<Period>('30d');
  protected readonly evoPeriod = signal<Period>('90d');
  protected readonly reportPeriod = signal<Period>('30d');
  protected readonly snapServer = signal<number | null>(null);
  protected readonly snapMessage = signal<string | null>(null);
  protected readonly createMessage = signal<string | null>(null);
  protected readonly scanPair = signal<readonly [number, number] | null>(null);
  protected readonly deleting = signal<ReportSummary | null>(null);
  protected readonly spec = signal<ReportSpec>(emptySpec(1));

  protected readonly rows = computed(() => historyRows(this.store.page()?.items ?? []));
  protected readonly evoSpec = computed(() => {
    const e = this.store.evolution();
    return e ? evolutionSpec(e) : null;
  });
  protected readonly finishedScans = computed(() =>
    this.scanner.scans().filter((s) => s.status === 'finished' || s.status === 'stopped'),
  );
  protected readonly finishedTests = computed(() =>
    this.speed.tests().filter((t) => t.status === 'finished'),
  );
  /** Captures come from the history (it knows whether the file is still there). */
  protected readonly captures = computed(() =>
    (this.store.page()?.items ?? []).filter((i) => i.kind === 'capture'),
  );
  protected readonly problem = computed(() => reportProblem(this.spec()));

  constructor() {
    void this.monitoring.init().then(() => {
      if (this.snapServer() === null) this.snapServer.set(this.monitoring.servers()[0]?.id ?? null);
    });
    void this.scanner.init();
    void this.speed.init();
    void this.projects.init();
    effect(() => {
      this.projects.revision();
      const id = this.projects.activeId();
      untracked(() => {
        this.spec.update((s) => ({
          ...s,
          projectId: id,
          scanIds: [],
          testIds: [],
          captureIds: [],
        }));
        this.setPeriod(this.period());
        void this.store.loadReports();
        const [from, to] = periodRange(this.evoPeriod(), Date.now());
        void this.store.loadEvolution(from, to);
      });
    });
    this.setReportPeriod('30d');
  }

  protected count(kind: HistoryKind): number {
    return this.store.page()?.counts.find(([k]) => k === kind)?.[1] ?? 0;
  }

  protected toggleKind(kind: HistoryKind): void {
    const now = this.store.filter().kinds;
    void this.store.loadHistory({
      kinds: now.includes(kind) ? now.filter((k) => k !== kind) : [...now, kind],
    });
  }

  protected setPeriod(p: Period): void {
    this.period.set(p);
    const [fromMs, toMs] = periodRange(p, Date.now());
    void this.store.loadHistory({ fromMs, toMs });
  }

  protected setEvolutionPeriod(p: Period): void {
    this.evoPeriod.set(p);
    const [from, to] = periodRange(p, Date.now());
    void this.store.loadEvolution(from, to);
  }

  protected setReportPeriod(p: Period): void {
    this.reportPeriod.set(p);
    const [fromMs, toMs] = periodRange(p, Date.now());
    this.set({ fromMs, toMs });
  }

  protected pageBy(step: -1 | 1): void {
    const offset = Math.max(0, this.store.filter().offset + step * PAGE_SIZE);
    void this.store.loadHistory({ offset });
  }

  protected open(row: HistoryRow): void {
    const link = openLink(row.item);
    if (link) void this.router.navigate([link.path], { queryParams: link.query });
  }

  protected action(a: TableMenuAction<HistoryRow>): void {
    const items = a.rows.map((r) => r.item);
    switch (a.id) {
      case 'open':
        if (a.rows[0]) this.open(a.rows[0]);
        break;
      case 'compare': {
        const scans = items
          .filter((i) => i.kind === 'scan')
          .sort((x, y) => x.timestamp - y.timestamp);
        if (scans.length === 2) {
          this.scanPair.set([scans[0].id, scans[1].id]);
          this.tab.set('compare');
        }
        break;
      }
      case 'export':
        this.spec.update((s) => ({
          ...s,
          kinds: [...new Set(items.map((i) => i.kind))],
          scanIds: items.filter((i) => i.kind === 'scan').map((i) => i.id),
          testIds: items.filter((i) => i.kind === 'speedTest').map((i) => i.id),
          captureIds: items.filter((i) => i.kind === 'capture').map((i) => i.id),
        }));
        this.tab.set('reports');
        break;
      case 'delete':
        for (const i of items.filter((x) => x.kind === 'monitoringSnapshot')) {
          void this.store.deleteSnapshot(i.id);
        }
        break;
    }
  }

  protected async snapshot(): Promise<void> {
    const id = this.snapServer();
    if (id === null) return;
    const err = await this.store.snapshot(id);
    this.snapMessage.set(err ? describeError(err) : 'Snapshot gespeichert.');
  }

  protected set(change: Partial<ReportSpec>): void {
    this.spec.update((s) => ({ ...s, ...change }));
  }

  protected toggleReportKind(kind: HistoryKind, on: boolean): void {
    this.spec.update((s) => ({
      ...s,
      kinds: on ? [...s.kinds.filter((k) => k !== kind), kind] : s.kinds.filter((k) => k !== kind),
    }));
  }

  protected pickMany(field: 'scanIds' | 'testIds' | 'captureIds', event: Event): void {
    const select = event.target as HTMLSelectElement;
    const ids = [...select.selectedOptions].map((o) => Number(o.value));
    this.set({ [field]: ids } as Partial<ReportSpec>);
  }

  protected setCompare(field: 'compareScans' | 'compareTests', index: 0 | 1, value: string): void {
    this.spec.update((s) => {
      const pair: [number | null, number | null] = s[field] ? [...s[field]!] : [null, null];
      pair[index] = value ? Number(value) : null;
      const full =
        pair[0] !== null && pair[1] !== null ? ([pair[0], pair[1]] as [number, number]) : null;
      return { ...s, [field]: full };
    });
  }

  /** Charts of the report in the paper palette (PDF only). */
  private async charts(spec: ReportSpec): Promise<ChartImage[]> {
    if (spec.format !== 'pdf') return [];
    const out: ChartImage[] = [];
    await this.store.loadEvolution(spec.fromMs, spec.toMs);
    const e = this.store.evolution();
    if (e && e.points.length > 1) {
      out.push({ title: 'Netzwerkentwicklung', pngBase64: await renderChartPng(evolutionSpec(e)) });
    }
    const tests = this.finishedTests()
      .filter(
        (t) =>
          (spec.fromMs === null || t.startedAt >= spec.fromMs) &&
          (spec.toMs === null || t.startedAt <= spec.toMs),
      )
      .filter((t) => spec.testIds.length === 0 || spec.testIds.includes(t.id))
      .sort((a, b) => a.startedAt - b.startedAt);
    if (tests.length > 1) {
      out.push({
        title: 'Durchsatz der Speed Tests',
        pngBase64: await renderChartPng({
          kind: 'line',
          x: 'time',
          series: [
            {
              name: 'Download',
              data: tests.map((t) => [t.startedAt, t.results.downloadBps] as const),
            },
            { name: 'Upload', data: tests.map((t) => [t.startedAt, t.results.uploadBps] as const) },
          ],
          axes: [{ format: formatBitrate }],
        }),
      });
    }
    return out;
  }

  protected async create(): Promise<void> {
    const spec = this.spec();
    this.createMessage.set(null);
    let charts: ChartImage[] = [];
    try {
      charts = await this.charts(spec);
    } catch (e) {
      console.warn('charts for the report could not be drawn', e);
    }
    const { report, error } = await this.store.create(spec, charts);
    if (error) this.createMessage.set(describeError(error));
    else if (report) this.createMessage.set(`Gespeichert: ${report.filePath}`);
    else this.createMessage.set('Abgebrochen.');
  }

  protected async again(r: ReportSummary): Promise<void> {
    try {
      this.spec.set({ ...(await this.store.spec(r.id)), projectId: this.projects.activeId() });
      await this.create();
    } catch (e) {
      this.createMessage.set(describeError(e as never));
    }
  }

  protected async remove(r: ReportSummary): Promise<void> {
    this.deleting.set(null);
    await this.store.remove(r.id);
  }
}

function emptySpec(projectId: number): ReportSpec {
  return {
    title: 'Netzwerkbericht',
    projectId,
    fromMs: null,
    toMs: null,
    kinds: [],
    scanIds: [],
    testIds: [],
    captureIds: [],
    compareScans: null,
    compareTests: null,
    format: 'pdf' as ReportFormat,
  };
}
