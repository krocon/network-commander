import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { describeError } from '../../core/errors/app-error';
import { ToolsStore } from '../../core/state/tools.store';
import { Chart } from '../../shared/chart/chart';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { DataColumn, DataTable, TableMenuAction, TableMenuItem } from '../../shared/data-table';
import { formatBitrate, formatBytes, formatMs, formatPercent } from '../../shared/format';
import { StatusBadge } from '../../shared/status-badge';
import { AutomationTab } from './automation-tab';
import { CompareTab } from './compare-tab';
import {
  DIRECTION_LABEL,
  HistoryRow,
  effectiveProtocol,
  formOfConfig,
  historyRows,
  liveFigures,
  modeLabel,
  speedChart,
  statusKind,
  statusText,
} from './speed-test-logic';
import { SpeedTestStore } from './speed-test.store';
import { TestConfig } from './test-config';

type Tab = 'measure' | 'automation' | 'compare';

/** Speed Test with iPerf3: measure (live), automate, compare. Measurements run in the backend. */
@Component({
  selector: 'app-speed-test-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AutomationTab,
    Chart,
    CompareTab,
    ConfirmDialog,
    DataTable,
    RouterLink,
    StatusBadge,
    TestConfig,
  ],
  host: { class: 'page' },
  template: `
    <header>
      <h1>Speed Test</h1>
      @if (iperf(); as tool) {
        <app-status-badge [kind]="tool.available ? 'online' : 'offline'">
          iPerf3 {{ tool.available ? (tool.version ?? '') : 'nicht gefunden' }}
        </app-status-badge>
      }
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

    @if (tools.detected() && !available()) {
      <section class="card missing" role="status">
        <h2>iPerf3 fehlt</h2>
        <p>
          Der Speed Test braucht iPerf3 (Version 3.16 oder neuer liefert Live-Werte als JSON, ältere
          als Text).
          <a routerLink="/integrations">Tools &amp; Integrations</a> zeigt, wie es sich einrichten
          lässt. Gespeicherte Messungen bleiben sichtbar.
        </p>
      </section>
    }
    @if (store.error(); as error) {
      <p class="card error" role="alert">{{ describe(error) }}</p>
    }

    @switch (tab()) {
      @case ('measure') {
        <section class="card" aria-label="Konfiguration">
          <app-test-config [available]="available()" />
        </section>

        @if (store.active(); as test) {
          <section class="card live" aria-label="Messung">
            <div class="bar">
              <h2>{{ test.label }}</h2>
              <app-status-badge [kind]="kind(test.status)">{{
                status(test.status)
              }}</app-status-badge>
              <span class="dim">
                {{ mode(test.config.mode) }} {{ protocolOf(test).toUpperCase() }} ·
                {{ test.config.serverAddress }}:{{ test.config.port }}
                {{ test.location ? ' · ' + test.location : '' }}
              </span>
              <span class="grow"></span>
              <button type="button" class="outline" (click)="reuse()">
                Konfiguration übernehmen
              </button>
            </div>
            @if (test.error) {
              <p class="error" role="alert">{{ test.error }}</p>
            }
            <div class="kpis">
              @for (d of figures().directions; track d.direction) {
                <div class="kpi">
                  <span class="dim"
                    >{{ directionLabel[d.direction] }}
                    {{ test.status === 'running' ? 'aktuell' : 'gemessen' }}</span
                  >
                  <strong>{{
                    bitrate(
                      test.status === 'running' ? d.current : (final(test, d.direction) ?? d.avg)
                    )
                  }}</strong>
                  <small class="dim"
                    >Ø {{ bitrate(d.avg) }} · max {{ bitrate(d.max) }} · min
                    {{ bitrate(d.min) }}</small
                  >
                </div>
              }
              @if (protocolOf(test) === 'udp') {
                <div class="kpi">
                  <span class="dim">Jitter</span
                  ><strong>{{ ms(test.results.jitterMs ?? figures().jitterMs) }}</strong>
                </div>
                <div class="kpi">
                  <span class="dim">Paketverlust</span
                  ><strong>{{ percent(test.results.packetLossPct ?? figures().lossPct) }}</strong>
                </div>
              } @else {
                <div class="kpi">
                  <span class="dim">Retransmissions</span
                  ><strong>{{ test.results.retransmits ?? figures().retransmits ?? '–' }}</strong>
                </div>
              }
              <div class="kpi">
                <span class="dim">Übertragen</span
                ><strong>{{ bytes(test.results.transferBytes ?? figures().bytes) }}</strong>
              </div>
              <div class="kpi">
                <span class="dim">Dauer</span
                ><strong>{{ seconds(test.results.durationSecs ?? figures().seconds) }}</strong>
              </div>
            </div>
            <app-chart
              class="chart"
              title="Bandbreite der Messung"
              emptyText="Warte auf das erste Intervall …"
              [spec]="chart()"
            />
          </section>
        }

        <section class="history" aria-label="Testhistorie">
          <h2>Testhistorie</h2>
          @if (store.tests().length === 0) {
            <p class="card dim">Noch keine Messung gespeichert.</p>
          } @else {
            <app-data-table
              class="table"
              label="Speed Tests"
              selection="multi"
              [toolbar]="true"
              [rows]="rows()"
              [columns]="columns"
              [menuItems]="menu"
              (rowClicked)="store.open($event.id)"
              (menuAction)="onMenu($event)"
            />
          }
          @if (exported(); as path) {
            <p class="dim" role="status">Gespeichert: {{ path }}</p>
          }
        </section>
      }
      @case ('automation') {
        <app-automation-tab />
      }
      @case ('compare') {
        <app-compare-tab />
      }
    }

    @if (deleting(); as ids) {
      <app-confirm-dialog
        title="Messungen löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="remove(ids)"
        (cancelled)="deleting.set(null)"
      >
        <p>{{ ids.length }} Messung(en) mit allen Intervallen werden endgültig gelöscht.</p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    header .tabs {
      display: flex;
      gap: 2px;
    }
    .card {
      margin-bottom: 12px;
    }
    .missing p,
    .error {
      margin: 0;
    }
    .error {
      color: var(--danger);
      border-color: var(--danger);
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .bar h2 {
      font-size: 14px;
      text-transform: none;
      letter-spacing: 0;
      color: var(--text);
      margin: 0;
    }
    .grow {
      flex: 1;
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    .kpi {
      display: grid;
      gap: 2px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--bg-app);
    }
    .kpi strong {
      font-size: 20px;
      font-weight: 600;
    }
    .chart {
      height: 260px;
    }
    .history h2 {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-dim);
      margin-bottom: 6px;
    }
    .table {
      height: 360px;
    }
  `,
})
export class SpeedTestPage {
  protected readonly store = inject(SpeedTestStore);
  protected readonly tools = inject(ToolsStore);

  protected readonly tabs: readonly { id: Tab; label: string }[] = [
    { id: 'measure', label: 'Messung' },
    { id: 'automation', label: 'Automatisierung' },
    { id: 'compare', label: 'Vergleich & Trends' },
  ];
  protected readonly tab = signal<Tab>('measure');
  protected readonly deleting = signal<number[] | null>(null);
  protected readonly exported = signal<string | null>(null);

  protected readonly describe = describeError;
  protected readonly status = statusText;
  protected readonly kind = statusKind;
  protected readonly mode = modeLabel;
  protected readonly protocolOf = (t: { config: Parameters<typeof effectiveProtocol>[0] }) =>
    effectiveProtocol(t.config);
  protected readonly bitrate = formatBitrate;
  protected readonly bytes = formatBytes;
  protected readonly ms = formatMs;
  protected readonly percent = formatPercent;
  protected readonly directionLabel = DIRECTION_LABEL;

  protected readonly iperf = computed(() => this.tools.tool('iperf3'));
  protected readonly available = computed(() => this.tools.isAvailable('iperf3'));
  protected readonly figures = computed(() =>
    liveFigures(this.store.points(), this.store.active()?.config.mode ?? 'tcpClient'),
  );
  protected readonly chart = computed(() => {
    const test = this.store.active();
    return speedChart(
      this.store.points(),
      test?.config.mode ?? 'tcpClient',
      test ? effectiveProtocol(test.config) : 'tcp',
    );
  });
  protected readonly rows = computed(() => historyRows(this.store.tests()));
  protected readonly columns: readonly DataColumn<HistoryRow>[] = [
    { property: 'started', label: 'Zeitpunkt', width: 130 },
    { property: 'label', label: 'Bezeichnung' },
    { property: 'location', label: 'Standort', width: 110 },
    { property: 'mode', label: 'Modus', width: 140 },
    { property: 'server', label: 'Server', width: 150, hidden: true },
    { property: 'download', label: 'Download', width: 100 },
    { property: 'upload', label: 'Upload', width: 100 },
    { property: 'jitter', label: 'Jitter', width: 80 },
    { property: 'loss', label: 'Verlust', width: 70 },
    { property: 'retransmits', label: 'Retr.', width: 60 },
    { property: 'transfer', label: 'Übertragen', width: 90, hidden: true },
    { property: 'status', label: 'Status', width: 110 },
  ];
  protected readonly menu: readonly TableMenuItem[] = [
    { id: 'open', label: 'Öffnen', needsRows: true },
    { id: 'csv', label: 'Mit Intervallen als CSV speichern', needsRows: true },
    { id: 'json', label: 'Mit Intervallen als JSON speichern', needsRows: true },
    { id: 'delete', label: 'Löschen …', needsRows: true },
  ];

  constructor() {
    // `?test=5` (dashboard, search) opens that test
    const route = inject(ActivatedRoute);
    const destroy = inject(DestroyRef);
    void this.store.init().then(() => {
      const sub = route.queryParamMap.subscribe((params) => {
        const test = Number(params.get('test'));
        if (!Number.isInteger(test) || test <= 0) return;
        this.tab.set('measure');
        void this.store.open(test);
      });
      destroy.onDestroy(() => sub.unsubscribe());
    });
  }

  protected final(
    test: { results: { uploadBps: number | null; downloadBps: number | null } },
    d: 'upload' | 'download',
  ) {
    return d === 'upload' ? test.results.uploadBps : test.results.downloadBps;
  }

  protected seconds(s: number | null): string {
    return s === null || !Number.isFinite(s) ? '–' : `${s.toFixed(1).replace('.', ',')} s`;
  }

  protected reuse(): void {
    const test = this.store.active();
    if (test) this.store.form.set(formOfConfig(test.config));
  }

  protected async onMenu(action: TableMenuAction<HistoryRow>): Promise<void> {
    const ids = action.rows.map((r) => r.id);
    if (action.id === 'open' && ids[0] !== undefined) await this.store.open(ids[0]);
    if (action.id === 'csv' || action.id === 'json') {
      const path = await this.store.exportTests(ids, action.id);
      if (path) this.exported.set(path);
    }
    if (action.id === 'delete') this.deleting.set(ids);
  }

  protected async remove(ids: number[]): Promise<void> {
    this.deleting.set(null);
    for (const id of ids) await this.store.remove(id);
  }
}
