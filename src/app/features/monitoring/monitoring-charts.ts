import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MetricKind, TimeRange } from '../../core/models/zabbix.models';
import { Chart } from '../../shared/chart/chart';
import { METRICS, RANGES, rangeOf, seriesChart } from './monitoring-charts-logic';
import { MonitoringStore } from './monitoring.store';

/** History of a metric for up to ten hosts: raw values up to 48 h, hourly trends beyond. */
@Component({
  selector: 'app-monitoring-charts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart],
  template: `
    <div class="bar">
      <div role="group" aria-label="Zeitraum">
        @for (r of ranges; track r.id) {
          <button
            type="button"
            class="chip"
            [attr.aria-pressed]="kind() === r.id"
            (click)="kind.set(r.id)"
          >
            {{ r.label }}
          </button>
        }
      </div>
      @if (kind() === 'custom') {
        <label
          >von
          <input
            type="datetime-local"
            [value]="from()"
            (change)="from.set($any($event.target).value)"
        /></label>
        <label
          >bis
          <input type="datetime-local" [value]="to()" (change)="to.set($any($event.target).value)"
        /></label>
      }
    </div>
    <div class="bar">
      <label>
        <span class="dim">Hosts (bis 10)</span>
        <select multiple size="4" (change)="pickHosts($event)">
          @for (h of store.hosts(); track h.hostId) {
            <option [value]="h.hostId" [selected]="hostIds().includes(h.hostId)">
              {{ h.name }}
            </option>
          }
        </select>
      </label>
      @if (rangeError(); as e) {
        <p class="error" role="alert">{{ e }}</p>
      }
      @if (store.seriesBusy()) {
        <span class="dim" role="status">wird geladen …</span>
      } @else if (store.series()[0]; as s) {
        <span class="dim"
          >Quelle:
          {{ s.source === 'trend' ? 'Trends (Stundenwerte mit Min/Max)' : 'History (Rohwerte)'
          }}{{ anyDownsampled() ? ' · für die Anzeige verdichtet' : '' }}</span
        >
      }
    </div>
    @if (hostIds().length === 0) {
      <p class="card dim">Hosts wählen (Tab „Hosts & Geräte“ lädt die Liste).</p>
    } @else {
      <div class="charts">
        @for (m of metrics; track m.id) {
          <section class="card">
            <h2>{{ m.label }}</h2>
            @if (metric() === m.id) {
              <app-chart
                class="chart"
                [title]="m.label"
                emptyText="Kein passendes Item für diese Hosts."
                [spec]="spec()"
              />
            } @else {
              <button type="button" class="outline" (click)="metric.set(m.id)">Anzeigen</button>
            }
          </section>
        }
      </div>
    }
  `,
  styles: `
    .bar {
      display: flex;
      align-items: end;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 8px;
    }
    .bar label {
      display: grid;
      gap: 2px;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .charts {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .chart {
      height: 240px;
    }
    .error {
      color: var(--danger);
      margin: 0;
    }
    select[multiple] {
      min-width: 260px;
    }
  `,
})
export class MonitoringCharts {
  protected readonly store = inject(MonitoringStore);
  protected readonly ranges = RANGES;
  protected readonly metrics = METRICS;
  protected readonly kind = signal<TimeRange['kind']>('last1h');
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly metric = signal<MetricKind>('throughput');
  protected readonly hostIds = signal<string[]>([]);
  private readonly range = computed(() => rangeOf(this.kind(), this.from(), this.to()));
  protected readonly rangeError = computed(() =>
    typeof this.range() === 'string' ? (this.range() as string) : null,
  );
  protected readonly spec = computed(() => seriesChart(this.store.series()));
  protected readonly anyDownsampled = computed(() =>
    this.store.series().some((s) => s.downsampled),
  );

  constructor() {
    effect(() => {
      this.store.serverId();
      untracked(() => {
        if (this.store.hosts().length === 0) void this.store.loadHosts();
      });
    });
    // the first host is chosen once the list is there
    effect(() => {
      const hosts = this.store.hosts();
      untracked(() => {
        if (this.hostIds().length === 0 && hosts.length) this.hostIds.set([hosts[0].hostId]);
      });
    });
    effect(() => {
      const range = this.range();
      const hostIds = this.hostIds();
      const metric = this.metric();
      if (typeof range === 'string' || hostIds.length === 0) return;
      untracked(() => void this.store.loadSeries({ hostIds, metric, range }));
    });
  }

  protected pickHosts(event: Event): void {
    const select = event.target as HTMLSelectElement;
    this.hostIds.set([...select.selectedOptions].map((o) => o.value).slice(0, 10));
  }
}
