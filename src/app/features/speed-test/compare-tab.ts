import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Chart } from '../../shared/chart/chart';
import { DataColumn, DataTable, tableHeight } from '../../shared/data-table';
import { formatDateTime } from '../../shared/format';
import {
  LocationRow,
  NO_LOCATION,
  PERIODS,
  deltaRows,
  filterFor,
  locationChart,
  locationRows,
  overlayChart,
  trendChart,
} from './speed-test-compare-logic';
import { SpeedTestStore } from './speed-test.store';

/** Test A against test B, statistics per location and the performance over time. */
@Component({
  selector: 'app-compare-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, DataTable],
  template: `
    <section class="card" aria-labelledby="ab-title">
      <h2 id="ab-title">Test A gegen Test B</h2>
      @if (finished().length < 2) {
        <p class="dim">Für einen Vergleich braucht es mindestens zwei abgeschlossene Messungen.</p>
      } @else {
        <div class="pick">
          <label>
            <span class="dim">Test A</span>
            <select (change)="a.set(+$any($event.target).value)">
              @for (t of finished(); track t.id) {
                <option [value]="t.id" [selected]="a() === t.id">{{ label(t) }}</option>
              }
            </select>
          </label>
          <label>
            <span class="dim">Test B</span>
            <select (change)="b.set(+$any($event.target).value)">
              @for (t of finished(); track t.id) {
                <option [value]="t.id" [selected]="b() === t.id">{{ label(t) }}</option>
              }
            </select>
          </label>
        </div>
        @if (comparison(); as c) {
          <div class="deltas">
            @for (row of rows(); track row.metric) {
              <div class="delta" [class]="row.verdict">
                <span class="dim">{{ row.label }}</span>
                <strong>{{ row.change }}</strong>
                <small>{{ row.a }} → {{ row.b }}</small>
                <small class="verdict">{{ row.verdictText }}</small>
              </div>
            }
          </div>
          <app-chart class="chart" title="Intervalle von Test A und B" [spec]="overlay()" />
        }
      }
    </section>

    <section class="card" aria-labelledby="trend-title">
      <h2 id="trend-title">Standorte und Entwicklung</h2>
      <div class="pick" role="group" aria-label="Filter">
        <label>
          <span class="dim">Zeitraum</span>
          <select (change)="period.set($any($event.target).value)">
            @for (p of periods; track p.id) {
              <option [value]="p.id" [selected]="period() === p.id">{{ p.label }}</option>
            }
          </select>
        </label>
        <label>
          <span class="dim">Standort</span>
          <select (change)="location.set($any($event.target).value)">
            <option value="" [selected]="location() === ''">alle</option>
            <option [value]="noLocation" [selected]="location() === noLocation">
              {{ noLocation }}
            </option>
            @for (l of store.locationNames(); track l) {
              <option [value]="l" [selected]="location() === l">{{ l }}</option>
            }
          </select>
        </label>
        <label>
          <span class="dim">Protokoll</span>
          <select (change)="protocol.set($any($event.target).value)">
            <option value="" [selected]="protocol() === ''">alle</option>
            <option value="tcp" [selected]="protocol() === 'tcp'">TCP</option>
            <option value="udp" [selected]="protocol() === 'udp'">UDP</option>
          </select>
        </label>
      </div>
      @if (store.history().length === 0) {
        <p class="dim">Keine abgeschlossenen Messungen für diesen Filter.</p>
      } @else {
        <h3>Historische Performance-Entwicklung</h3>
        <app-chart class="chart" title="Durchsatz über die Zeit" [spec]="trend()" />
        <h3>Standortvergleich (Median)</h3>
        <div class="split">
          <app-chart class="chart small" title="Median je Standort" [spec]="locationSpec()" />
          <app-data-table
            label="Standorte"
            [style.height.px]="locationHeight()"
            [rows]="locations()"
            [columns]="locationColumns"
          />
        </div>
      }
    </section>
  `,
  styles: `
    :host {
      display: grid;
      gap: 12px;
    }
    .pick {
      display: flex;
      gap: 14px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .pick label {
      display: grid;
      gap: 3px;
    }
    .deltas {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    .delta {
      display: grid;
      gap: 2px;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-left-width: 4px;
      border-radius: var(--radius);
      background: var(--bg-app);
    }
    .delta.better {
      border-left-color: var(--ok);
    }
    .delta.worse {
      border-left-color: var(--danger);
    }
    .delta strong {
      font-size: 18px;
    }
    .chart {
      height: 260px;
    }
    .chart.small {
      height: 220px;
    }
    h3 {
      font-size: 12px;
      margin: 12px 0 6px;
    }
    .split {
      display: grid;
      grid-template-columns: 1fr 1.3fr;
      gap: 12px;
      align-items: start;
    }
  `,
})
export class CompareTab {
  protected readonly store = inject(SpeedTestStore);
  protected readonly periods = PERIODS;
  protected readonly noLocation = NO_LOCATION;
  protected readonly a = signal<number | null>(null);
  protected readonly b = signal<number | null>(null);
  protected readonly period = signal('30');
  protected readonly location = signal('');
  protected readonly protocol = signal('');

  protected readonly finished = computed(() =>
    this.store.tests().filter((t) => t.status === 'finished'),
  );
  protected readonly comparison = computed(() => {
    const c = this.store.comparison();
    return c && c.a.summary.id === this.a() && c.b.summary.id === this.b() ? c : null;
  });
  protected readonly rows = computed(() => deltaRows(this.comparison()?.deltas ?? []));
  protected readonly overlay = computed(() => {
    const c = this.comparison();
    return c ? overlayChart(c) : { kind: 'line' as const, x: 'value' as const, series: [] };
  });
  protected readonly trend = computed(() => trendChart(this.store.history()));
  protected readonly locations = computed(() => locationRows(this.store.locations()));
  protected readonly locationSpec = computed(() => locationChart(this.store.locations()));
  protected readonly locationHeight = computed(() =>
    tableHeight(Math.min(8, Math.max(1, this.locations().length))),
  );
  protected readonly locationColumns: readonly DataColumn<LocationRow>[] = [
    { property: 'location', label: 'Standort', width: 130 },
    { property: 'runs', label: 'Läufe', width: 60 },
    { property: 'download', label: 'Download', width: 100 },
    { property: 'downloadRange', label: 'Download min–max' },
    { property: 'upload', label: 'Upload', width: 100 },
    { property: 'uploadRange', label: 'Upload min–max', hidden: true },
    { property: 'jitter', label: 'Jitter', width: 80 },
    { property: 'loss', label: 'Verlust', width: 80 },
  ];

  constructor() {
    // default: the two newest finished tests
    effect(() => {
      const list = this.finished();
      untracked(() => {
        if (this.a() === null && list.length >= 2) {
          this.b.set(list[0].id);
          this.a.set(list[1].id);
        }
      });
    });
    effect(() => {
      const a = this.a();
      const b = this.b();
      if (a !== null && b !== null && a !== b) untracked(() => void this.store.compare(a, b));
    });
    effect(() => {
      const filter = filterFor(this.period(), this.location(), this.protocol(), Date.now());
      // reload when a measurement finished
      const finished = this.finished().length;
      untracked(() => {
        if (finished >= 0) void this.store.loadTrends(filter);
      });
    });
  }

  protected label(t: { startedAt: number; label: string; location: string | null }): string {
    return `${formatDateTime(t.startedAt)} · ${t.label}${t.location ? ` · ${t.location}` : ''}`;
  }
}
