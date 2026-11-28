import { ChangeDetectionStrategy, Component, effect, inject, untracked } from '@angular/core';
import { formatDateTime } from '../../shared/format';
import { StatusBadge } from '../../shared/status-badge';
import { MonitoringStore } from './monitoring.store';

/** Host groups, segments, templates, discovery rules and found devices of the Zabbix server. */
@Component({
  selector: 'app-monitoring-discovery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StatusBadge],
  template: `
    @if (store.discovery(); as d) {
      @for (n of d.notes; track n) {
        <p class="dim" role="note">{{ n }}</p>
      }
      <div class="grid">
        <section class="card">
          <h2>Hostgruppen</h2>
          <ul>
            @for (g of d.groups; track g.id) {
              <li>
                {{ g.name }} <span class="dim">{{ g.count }}</span>
              </li>
            } @empty {
              <li class="dim">keine</li>
            }
          </ul>
        </section>
        <section class="card">
          <h2>Netzwerksegmente</h2>
          <ul>
            @for (s of d.segments; track s.id) {
              <li class="mono">
                {{ s.name }} <span class="dim">{{ s.count }} Hosts</span>
              </li>
            } @empty {
              <li class="dim">Hosts laden, um Segmente zu sehen</li>
            }
          </ul>
        </section>
        <section class="card">
          <h2>Monitoring Templates</h2>
          <ul>
            @for (t of d.templates; track t.id) {
              <li>
                {{ t.name }} <span class="dim">{{ t.count }}</span>
              </li>
            } @empty {
              <li class="dim">keine</li>
            }
          </ul>
        </section>
        <section class="card">
          <h2>Discovery-Regeln</h2>
          <ul>
            @for (r of d.rules; track r.ruleId) {
              <li>
                <app-status-badge [kind]="r.enabled ? 'online' : 'unknown'">{{
                  r.enabled ? 'aktiv' : 'aus'
                }}</app-status-badge>
                {{ r.name }} <span class="dim mono">{{ r.ipRange }} · {{ r.delay }}</span>
              </li>
            } @empty {
              <li class="dim">keine</li>
            }
          </ul>
        </section>
        <section class="card wide">
          <h2>Erkannte Geräte ({{ d.discovered.length }})</h2>
          <ul class="cols">
            @for (h of d.discovered; track h.dhostId) {
              <li>
                <app-status-badge [kind]="h.up ? 'online' : 'offline'">{{
                  h.up ? 'erreichbar' : 'weg'
                }}</app-status-badge>
                <span class="mono">{{ h.ip ?? '–' }}</span>
                <span class="dim">{{
                  h.up
                    ? h.lastUp
                      ? 'seit ' + time(h.lastUp)
                      : ''
                    : h.lastDown
                      ? 'seit ' + time(h.lastDown)
                      : ''
                }}</span>
              </li>
            } @empty {
              <li class="dim">keine</li>
            }
          </ul>
        </section>
      </div>
    } @else {
      <p class="dim" role="status">Wird geladen …</p>
    }
  `,
  styles: `
    .grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .wide {
      grid-column: 1 / -1;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 3px;
      max-height: 240px;
      overflow: auto;
    }
    .cols {
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    }
    li {
      display: flex;
      gap: 8px;
      align-items: center;
    }
  `,
})
export class MonitoringDiscovery {
  protected readonly store = inject(MonitoringStore);
  protected readonly time = formatDateTime;

  constructor() {
    effect(() => {
      this.store.serverId();
      untracked(() => void this.store.loadDiscovery());
    });
  }
}
