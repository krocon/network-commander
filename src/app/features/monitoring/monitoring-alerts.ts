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
import { describeError } from '../../core/errors/app-error';
import { TimeRange, ZabbixProblem } from '../../core/models/zabbix.models';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { DataColumn, DataTable, TableMenuAction, TableMenuItem } from '../../shared/data-table';
import { formatDateTime } from '../../shared/format';
import { StatusBadge } from '../../shared/status-badge';
import {
  ProblemRow,
  SEVERITIES,
  ackError,
  filterProblems,
  problemRows,
  severityKind,
  severityLabel,
} from './monitoring-alerts-logic';
import { MonitoringStore } from './monitoring.store';

/**
 * Active problems and the problem history of Zabbix, event details with escalation and sent
 * notifications, acknowledgement (sent to Zabbix) and the configured e-mail and webhook setup.
 */
@Component({
  selector: 'app-monitoring-alerts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, DataTable, StatusBadge],
  template: `
    <div class="bar">
      <div role="group" aria-label="Ansicht">
        <button
          type="button"
          class="chip"
          [attr.aria-pressed]="mode() === 'active'"
          (click)="mode.set('active')"
        >
          Aktive Probleme ({{ store.problems().length }})
        </button>
        <button
          type="button"
          class="chip"
          [attr.aria-pressed]="mode() === 'history'"
          (click)="mode.set('history')"
        >
          Problemhistorie
        </button>
      </div>
      @if (mode() === 'history') {
        <select
          aria-label="Zeitraum der Historie"
          (change)="historyRange.set($any($event.target).value)"
        >
          <option value="last24h" [selected]="historyRange() === 'last24h'">24 Stunden</option>
          <option value="last7d" [selected]="historyRange() === 'last7d'">7 Tage</option>
          <option value="last30d" [selected]="historyRange() === 'last30d'">30 Tage</option>
        </select>
      }
      <label
        ><span class="dim">ab Schweregrad</span>
        <select (change)="minSeverity.set(+$any($event.target).value)">
          @for (s of severities; track s.level) {
            <option [value]="s.level" [selected]="minSeverity() === s.level">{{ s.label }}</option>
          }
        </select>
      </label>
      <label class="check"
        ><input
          type="checkbox"
          [checked]="openOnly()"
          (change)="openOnly.set($any($event.target).checked)"
        />
        nur unquittierte</label
      >
      <span class="grow"></span>
      <button type="button" class="outline" [disabled]="store.problemsBusy()" (click)="reload()">
        {{ store.problemsBusy() ? 'Lädt …' : 'Aktualisieren' }}
      </button>
    </div>
    @if (critical() > 0 && mode() === 'active') {
      <p class="critical" role="alert">
        ⛔ {{ critical() }} kritische Probleme (Hoch/Katastrophe) offen
      </p>
    }
    <div class="split">
      <app-data-table
        class="table"
        label="Probleme"
        selection="multi"
        [toolbar]="true"
        [rows]="rows()"
        [columns]="columns"
        [menuItems]="menu"
        (rowClicked)="selected.set($event.eventId)"
        (menuAction)="onMenu($event)"
      />
      @if (detail(); as p) {
        <section class="detail" aria-label="Ereignis">
          <h2>{{ p.name }}</h2>
          <app-status-badge [kind]="kind(p.severity)"
            >{{ severities[p.severity]?.symbol }} {{ label(p.severity) }}</app-status-badge
          >
          <dl>
            <dt>Host</dt>
            <dd>{{ p.hostName ?? '–' }}</dd>
            <dt>Seit</dt>
            <dd>{{ time(p.clock) }}</dd>
            <dt>Gelöst</dt>
            <dd>{{ p.rClock ? time(p.rClock) : 'offen' }}</dd>
            <dt>Trigger</dt>
            <dd class="mono">{{ p.expression ?? '–' }}</dd>
            @if (p.opdata) {
              <dt>Daten</dt>
              <dd>{{ p.opdata }}</dd>
            }
            <dt>Manuell schließbar</dt>
            <dd>{{ p.manualClose ? 'ja' : 'nein' }}</dd>
          </dl>
          <h3>Eskalation und Benachrichtigungen</h3>
          <ul>
            @for (a of p.alerts; track $index) {
              <li>
                <app-status-badge
                  [kind]="
                    a.status === 'sent' ? 'online' : a.status === 'failed' ? 'offline' : 'busy'
                  "
                  >{{
                    a.status === 'sent'
                      ? 'gesendet'
                      : a.status === 'failed'
                        ? 'fehlgeschlagen'
                        : 'ausstehend'
                  }}</app-status-badge
                >
                Schritt {{ a.step }} · {{ a.mediaType ?? 'Medium' }} an {{ a.sendTo }} ·
                {{ time(a.clock) }}{{ a.error ? ' · ' + a.error : '' }}
              </li>
            } @empty {
              <li class="dim">keine (oder keine Rechte für alert.get)</li>
            }
          </ul>
          <h3>Quittungen</h3>
          <ul>
            @for (k of p.acknowledges; track $index) {
              <li>
                {{ time(k.clock) }} · {{ k.user }} · {{ k.actions.join(', ')
                }}{{ k.message ? ': ' + k.message : '' }}
              </li>
            } @empty {
              <li class="dim">keine</li>
            }
          </ul>
          @if (mode() === 'active') {
            <button type="button" class="primary" (click)="openAck([p])">Quittieren …</button>
          }
        </section>
      }
    </div>
    <section class="card integrations" aria-label="Benachrichtigungen">
      <h2>Benachrichtigungen (E-Mail & Webhooks)</h2>
      @if (store.integrations(); as i) {
        @if (i.permissionNote) {
          <p class="dim">{{ i.permissionNote }}</p>
        }
        <div class="two">
          <ul>
            @for (m of i.mediaTypes; track m.id) {
              <li>
                <app-status-badge [kind]="m.enabled ? 'online' : 'unknown'">{{
                  m.enabled ? 'aktiv' : 'aus'
                }}</app-status-badge>
                {{ m.name }} <span class="dim">{{ m.kind }}</span>
              </li>
            }
          </ul>
          <ul>
            @for (a of i.actions; track a.id) {
              <li>
                <app-status-badge [kind]="a.enabled ? 'online' : 'unknown'">{{
                  a.enabled ? 'aktiv' : 'aus'
                }}</app-status-badge>
                {{ a.name }} <span class="dim">{{ a.eventSource }}</span>
              </li>
            }
          </ul>
        </div>
      } @else {
        <p class="dim">wird geladen …</p>
      }
    </section>
    @if (acking(); as list) {
      <app-confirm-dialog
        [title]="list.length + ' Problem(e) quittieren'"
        confirmLabel="An Zabbix senden"
        (confirmed)="sendAck(list)"
        (cancelled)="acking.set(null)"
      >
        <label class="field"
          ><span>Kommentar</span
          ><textarea
            rows="3"
            maxlength="2048"
            [value]="ackMessage()"
            (input)="ackMessage.set($any($event.target).value)"
          ></textarea>
        </label>
        <label class="check"
          ><input
            type="checkbox"
            [checked]="ackClose()"
            (change)="ackClose.set($any($event.target).checked)"
          />
          Problem schließen (nur wenn der Trigger es erlaubt)</label
        >
        @if (ackProblem(); as e) {
          <p class="error" role="alert">{{ e }}</p>
        }
      </app-confirm-dialog>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 0;
    }
    .bar {
      display: flex;
      align-items: end;
      gap: 10px;
      flex-wrap: wrap;
    }
    .bar label {
      display: grid;
      gap: 2px;
    }
    .check {
      display: flex !important;
      gap: 6px;
      align-items: center;
    }
    .grow {
      flex: 1;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .critical {
      margin: 0;
      color: var(--danger);
      font-weight: 600;
    }
    .split {
      display: flex;
      gap: 10px;
      min-height: 320px;
    }
    .table {
      flex: 1;
      min-width: 0;
    }
    .detail {
      width: 380px;
      flex: none;
      overflow: auto;
      padding: 8px 10px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg-panel);
    }
    .detail h2 {
      font-size: 14px;
      margin-bottom: 6px;
    }
    h3 {
      font-size: 12px;
      margin: 10px 0 4px;
    }
    dl {
      display: grid;
      grid-template-columns: 110px 1fr;
      gap: 4px 8px;
      margin: 8px 0 0;
    }
    dt {
      color: var(--text-dim);
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .two {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .field {
      display: grid;
      gap: 4px;
    }
    textarea {
      width: 100%;
    }
    .error {
      color: var(--danger);
    }
  `,
})
export class MonitoringAlerts {
  protected readonly store = inject(MonitoringStore);
  protected readonly severities = SEVERITIES;
  protected readonly kind = severityKind;
  protected readonly label = severityLabel;
  protected readonly time = formatDateTime;
  protected readonly mode = signal<'active' | 'history'>('active');
  protected readonly historyRange = signal<TimeRange['kind']>('last7d');
  protected readonly minSeverity = signal(0);
  protected readonly openOnly = signal(false);
  protected readonly selected = signal<string | null>(null);
  protected readonly acking = signal<ZabbixProblem[] | null>(null);
  protected readonly ackMessage = signal('');
  protected readonly ackClose = signal(false);
  protected readonly ackProblem = signal<string | null>(null);
  private readonly now = signal(Date.now());

  private readonly list = computed(() =>
    this.mode() === 'active' ? this.store.problems() : this.store.history(),
  );
  private readonly shown = computed(() =>
    filterProblems(this.list(), {
      minSeverity: this.minSeverity(),
      unacknowledgedOnly: this.openOnly(),
      text: '',
    }),
  );
  protected readonly rows = computed(() => problemRows(this.shown(), this.now()));
  protected readonly detail = computed(
    () => this.list().find((p) => p.eventId === this.selected()) ?? null,
  );
  protected readonly critical = computed(
    () => this.store.problems().filter((p) => p.severity >= 4 && !p.acknowledged).length,
  );
  protected readonly columns: readonly DataColumn<ProblemRow>[] = [
    { property: 'severity', label: 'Schweregrad', width: 140 },
    { property: 'host', label: 'Host', width: 160 },
    { property: 'name', label: 'Problem' },
    { property: 'since', label: 'Seit', width: 130 },
    { property: 'duration', label: 'Dauer', width: 100 },
    { property: 'ack', label: 'Quittung', width: 110 },
    { property: 'alerts', label: 'Benachrichtigt', width: 170, hidden: true },
  ];
  protected readonly menu: readonly TableMenuItem[] = [
    { id: 'ack', label: 'Quittieren …', needsRows: true },
  ];

  constructor() {
    effect(() => {
      this.store.serverId();
      untracked(() => {
        void this.store.loadProblems();
        void this.store.loadIntegrations();
      });
    });
    effect(() => {
      const mode = this.mode();
      const range = this.historyRange();
      if (mode === 'history')
        untracked(() => void this.store.loadHistory({ kind: range } as TimeRange));
    });
    const timer = setInterval(() => {
      if (!document.hidden && this.mode() === 'active') {
        this.now.set(Date.now());
        void this.store.loadProblems();
      }
    }, 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected reload(): void {
    if (this.mode() === 'active') void this.store.loadProblems();
    else void this.store.loadHistory({ kind: this.historyRange() } as TimeRange);
  }

  protected onMenu(a: TableMenuAction<ProblemRow>): void {
    if (a.id !== 'ack') return;
    const ids = new Set(a.rows.map((r) => r.eventId));
    this.openAck(this.store.problems().filter((p) => ids.has(p.eventId)));
  }

  protected openAck(list: ZabbixProblem[]): void {
    this.ackMessage.set('');
    this.ackClose.set(false);
    this.ackProblem.set(null);
    this.acking.set(list);
  }

  protected async sendAck(list: ZabbixProblem[]): Promise<void> {
    const problem = ackError(this.ackMessage(), this.ackClose(), list);
    if (problem) {
      this.ackProblem.set(problem);
      return;
    }
    const error = await this.store.acknowledge({
      eventIds: list.map((p) => p.eventId),
      message: this.ackMessage().trim(),
      close: this.ackClose(),
      changeSeverity: null,
    });
    if (error) this.ackProblem.set(describeError(error));
    else this.acking.set(null);
  }
}
