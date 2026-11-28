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
import { RefreshCw } from 'lucide';
import { formatBitrate, formatMs, formatPercent, formatTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import { SEVERITIES, severityKind } from './monitoring-alerts-logic';
import { MonitoringStore } from './monitoring.store';

/**
 * The ten widgets of the monitoring dashboard. Auto-refresh (off / 30 s / 60 s) pauses while the
 * window is hidden or the tab is left, and never starts while a refresh still runs.
 */
@Component({
  selector: 'app-monitoring-dashboard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, StatusBadge],
  template: `
    <div class="bar">
      <label>
        <span class="dim">Automatisch aktualisieren</span>
        <select (change)="every.set(+$any($event.target).value)">
          <option value="0" [selected]="every() === 0">aus</option>
          <option value="30" [selected]="every() === 30">alle 30 s</option>
          <option value="60" [selected]="every() === 60">alle 60 s</option>
        </select>
      </label>
      <button
        type="button"
        class="outline"
        [disabled]="store.dashboardBusy()"
        (click)="store.refreshDashboard()"
      >
        <app-icon [icon]="refresh" [size]="14" />
        {{ store.dashboardBusy() ? 'Lädt …' : 'Aktualisieren' }}
      </button>
      @if (d(); as s) {
        <span class="dim" role="status"
          >Stand {{ time(s.refreshedAt)
          }}{{ paused() ? ' · pausiert (Fenster im Hintergrund)' : '' }}</span
        >
      }
    </div>
    <div class="tiles">
      <div class="tile">
        <span class="dim">Total Hosts</span><strong>{{ d()?.totalHosts ?? '–' }}</strong>
      </div>
      <div class="tile">
        <span class="dim">Available Hosts</span><strong>{{ d()?.availableHosts ?? '–' }}</strong>
      </div>
      <div class="tile">
        <span class="dim">Unavailable Hosts</span
        ><strong>{{ d()?.unavailableHosts ?? '–' }}</strong>
      </div>
      <div class="tile wide">
        <span class="dim">Active Problems</span>
        <strong>{{ d()?.activeProblems ?? '–' }}</strong>
        @if (d(); as s) {
          <span class="sev">
            @for (sev of severities; track sev.level) {
              @if (s.problemsBySeverity[sev.level]) {
                <app-status-badge [kind]="kind(sev.level)"
                  >{{ sev.symbol }} {{ sev.label }}:
                  {{ s.problemsBySeverity[sev.level] }}</app-status-badge
                >
              }
            }
          </span>
        }
      </div>
      <div class="tile">
        <span class="dim">Network Throughput</span
        ><strong>{{ bitrate(d()?.networkThroughputBps) }}</strong>
      </div>
      <div class="tile">
        <span class="dim">CPU Usage (Ø)</span><strong>{{ percent(d()?.cpuUsagePct) }}</strong>
      </div>
      <div class="tile">
        <span class="dim">Memory Usage (Ø)</span><strong>{{ percent(d()?.memoryUsagePct) }}</strong>
      </div>
      <div class="tile">
        <span class="dim">Network Latency (Ø)</span><strong>{{ ms(d()?.networkLatencyMs) }}</strong>
      </div>
      <div class="tile">
        <span class="dim">System Availability</span
        ><strong>{{ percent(d()?.systemAvailabilityPct) }}</strong>
      </div>
      <div class="tile wide">
        <span class="dim">Interface Traffic (Top 5)</span>
        <ul>
          @for (t of d()?.interfaceTraffic ?? []; track t.hostId + t.interface) {
            <li>
              <span
                >{{ t.host }} · <span class="mono">{{ t.interface }}</span></span
              ><span>↓ {{ bitrate(t.inBps) }} ↑ {{ bitrate(t.outBps) }}</span>
            </li>
          } @empty {
            <li class="dim">keine Interface-Werte</li>
          }
        </ul>
      </div>
    </div>
  `,
  styles: `
    .bar {
      display: flex;
      align-items: end;
      gap: 10px;
      margin-bottom: 10px;
      flex-wrap: wrap;
    }
    .bar label {
      display: grid;
      gap: 2px;
    }
    .bar button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .tile {
      display: grid;
      gap: 4px;
      align-content: start;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
    }
    .tile strong {
      font-size: 22px;
      font-weight: 600;
    }
    .tile.wide {
      grid-column: span 2;
    }
    .sev {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      display: flex;
      justify-content: space-between;
      gap: 10px;
    }
  `,
})
export class MonitoringDashboard {
  protected readonly store = inject(MonitoringStore);
  protected readonly refresh = RefreshCw;
  protected readonly severities = SEVERITIES;
  protected readonly kind = severityKind;
  protected readonly time = formatTime;
  protected readonly bitrate = formatBitrate;
  protected readonly percent = formatPercent;
  protected readonly ms = formatMs;
  protected readonly every = signal(60);
  protected readonly paused = signal(false);
  protected readonly d = computed(() => this.store.dashboard());

  constructor() {
    const onVisibility = () => this.paused.set(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    let timer: ReturnType<typeof setInterval> | undefined;
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(timer);
    });
    effect(() => {
      this.store.serverId();
      untracked(() => void this.store.refreshDashboard());
    });
    effect(() => {
      const every = this.every();
      clearInterval(timer);
      if (every > 0) {
        timer = setInterval(() => {
          if (!document.hidden && !this.store.dashboardBusy()) void this.store.refreshDashboard();
        }, every * 1000);
      }
    });
  }
}
