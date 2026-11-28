import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide';
import { describeError } from '../../core/errors/app-error';
import { SeriesItem } from '../../core/models/iperf.models';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import {
  IntervalUnit,
  emptyItem,
  intervalMinutes,
  intervalText,
  moveItem,
} from './automation-logic';
import { SpeedTestStore } from './speed-test.store';

/**
 * Schedules (a profile every N minutes) and series (several profiles in a row). Both only run while
 * Network Commander is open.
 */
@Component({
  selector: 'app-automation-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, Icon, StatusBadge],
  template: `
    <p class="card notice" role="note">
      Zeitpläne und Testreihen laufen nur, solange Network Commander geöffnet ist. Bei geschlossener
      App oder im Ruhezustand pausieren sie; danach läuft ein fälliger Plan einmal, verpasste Läufe
      werden nicht nachgeholt. Es läuft nie mehr als eine Messung gleichzeitig.
    </p>
    @if (store.profiles().length === 0) {
      <p class="card dim">
        Zeitpläne und Testreihen bauen auf Testprofilen auf. Zuerst im Tab „Messung“ eine
        Konfiguration als Profil speichern.
      </p>
    } @else {
      <div class="columns">
        <section class="card" aria-labelledby="schedules-title">
          <h2 id="schedules-title">Zeitgesteuerte Messungen</h2>
          <ul class="list">
            @for (s of store.schedules(); track s.id) {
              <li>
                <div class="line">
                  <strong>{{ s.name }}</strong>
                  <app-status-badge [kind]="s.enabled ? 'online' : 'unknown'">{{
                    s.enabled ? 'aktiv' : 'pausiert'
                  }}</app-status-badge>
                  <span class="grow"></span>
                  <button
                    type="button"
                    class="outline"
                    (click)="store.toggleSchedule(s.id, !s.enabled)"
                  >
                    {{ s.enabled ? 'Pausieren' : 'Aktivieren' }}
                  </button>
                  <button
                    type="button"
                    [attr.aria-label]="'Zeitplan ' + s.name + ' löschen'"
                    (click)="deleteSchedule.set(s.id)"
                  >
                    <app-icon [icon]="icons.trash" [size]="14" />
                  </button>
                </div>
                <small class="dim">
                  {{ profileName(s.profileId) }} · {{ interval(s.intervalMins)
                  }}{{ s.location ? ' · ' + s.location : '' }} · nächster Lauf
                  {{ s.enabled ? time(s.nextRunAt) : '–' }} · letzter
                  {{ s.lastRunAt ? time(s.lastRunAt) : 'noch keiner' }}
                </small>
              </li>
            } @empty {
              <li class="dim">Noch kein Zeitplan.</li>
            }
          </ul>
          <form
            class="new"
            aria-label="Neuer Zeitplan"
            (submit)="$event.preventDefault(); saveSchedule()"
          >
            <h3>Neuer Zeitplan</h3>
            <label
              ><span>Name</span
              ><input
                type="text"
                maxlength="80"
                [value]="sName()"
                (input)="sName.set(value($event))"
            /></label>
            <label>
              <span>Profil</span>
              <select (change)="sProfile.set(+$any($event.target).value)">
                @for (p of store.profiles(); track p.id) {
                  <option [value]="p.id" [selected]="sProfileId() === p.id">{{ p.name }}</option>
                }
              </select>
            </label>
            <label
              ><span>Standort</span
              ><input
                type="text"
                maxlength="80"
                [value]="sLocation()"
                (input)="sLocation.set(value($event))"
            /></label>
            <label class="interval">
              <span>Intervall</span>
              <input
                type="text"
                inputmode="decimal"
                [value]="sEvery()"
                (input)="sEvery.set(value($event))"
              />
              <select aria-label="Einheit" (change)="sUnit.set($any($event.target).value)">
                <option value="min" [selected]="sUnit() === 'min'">Minuten</option>
                <option value="h" [selected]="sUnit() === 'h'">Stunden</option>
              </select>
            </label>
            <button type="submit" class="primary">Zeitplan anlegen</button>
            @if (sError(); as e) {
              <p class="error" role="alert">{{ e }}</p>
            }
          </form>
        </section>

        <section class="card" aria-labelledby="series-title">
          <h2 id="series-title">Testreihen</h2>
          @if (store.seriesRun(); as run) {
            <div class="run" role="status">
              <app-status-badge
                [kind]="
                  run.status === 'running' || run.status === 'pausing'
                    ? 'busy'
                    : run.status === 'finished'
                      ? 'online'
                      : 'warning'
                "
              >
                {{ run.name }}: Schritt {{ run.step }} von {{ run.total }} ·
                {{ runText(run.status) }}
              </app-status-badge>
              @if (run.message) {
                <span class="error">{{ run.message }}</span>
              }
              @if (run.status === 'running' || run.status === 'pausing') {
                <progress [value]="run.step" [max]="run.total"></progress>
                <button type="button" class="outline" (click)="store.stopSeries()">
                  Abbrechen
                </button>
              }
            </div>
          }
          <ul class="list">
            @for (s of store.series(); track s.id) {
              <li>
                <div class="line">
                  <strong>{{ s.name }}</strong>
                  <span class="dim">{{ s.items.length }} Schritte · {{ s.pauseSecs }} s Pause</span>
                  <span class="grow"></span>
                  <button
                    type="button"
                    class="outline"
                    [disabled]="seriesBusy()"
                    (click)="store.runSeries(s.id)"
                  >
                    Starten
                  </button>
                  <button
                    type="button"
                    [attr.aria-label]="'Testreihe ' + s.name + ' löschen'"
                    (click)="deleteSeries.set(s.id)"
                  >
                    <app-icon [icon]="icons.trash" [size]="14" />
                  </button>
                </div>
                <small class="dim">
                  @for (item of s.items; track $index) {
                    {{ $index + 1 }}. {{ profileName(item.profileId)
                    }}{{ item.serverAddress ? ' → ' + item.serverAddress : ''
                    }}{{ $last ? '' : ' · ' }}
                  }
                </small>
              </li>
            } @empty {
              <li class="dim">Noch keine Testreihe.</li>
            }
          </ul>
          <form
            class="new"
            aria-label="Neue Testreihe"
            (submit)="$event.preventDefault(); saveSeries()"
          >
            <h3>Neue Testreihe</h3>
            <label
              ><span>Name</span
              ><input
                type="text"
                maxlength="80"
                [value]="rName()"
                (input)="rName.set(value($event))"
            /></label>
            <label
              ><span>Pause zwischen Schritten (s)</span
              ><input
                type="number"
                min="0"
                max="3600"
                [value]="rPause()"
                (input)="rPause.set(value($event))"
            /></label>
            <ol class="steps" aria-label="Schritte">
              @for (item of rItems(); track $index; let i = $index) {
                <li>
                  <select
                    [attr.aria-label]="'Profil von Schritt ' + (i + 1)"
                    (change)="setItem(i, { profileId: +$any($event.target).value })"
                  >
                    @for (p of store.profiles(); track p.id) {
                      <option [value]="p.id" [selected]="item.profileId === p.id">
                        {{ p.name }}
                      </option>
                    }
                  </select>
                  <input
                    type="text"
                    class="mono"
                    placeholder="Server wie im Profil"
                    [attr.aria-label]="'Server von Schritt ' + (i + 1)"
                    [value]="item.serverAddress ?? ''"
                    (input)="setItem(i, { serverAddress: value($event) || null })"
                  />
                  <input
                    type="text"
                    placeholder="Standort"
                    [attr.aria-label]="'Standort von Schritt ' + (i + 1)"
                    [value]="item.location ?? ''"
                    (input)="setItem(i, { location: value($event) || null })"
                  />
                  <button
                    type="button"
                    [disabled]="i === 0"
                    [attr.aria-label]="'Schritt ' + (i + 1) + ' nach oben'"
                    (click)="move(i, -1)"
                  >
                    <app-icon [icon]="icons.up" [size]="13" />
                  </button>
                  <button
                    type="button"
                    [disabled]="i === rItems().length - 1"
                    [attr.aria-label]="'Schritt ' + (i + 1) + ' nach unten'"
                    (click)="move(i, 1)"
                  >
                    <app-icon [icon]="icons.down" [size]="13" />
                  </button>
                  <button
                    type="button"
                    [attr.aria-label]="'Schritt ' + (i + 1) + ' entfernen'"
                    (click)="removeItem(i)"
                  >
                    <app-icon [icon]="icons.trash" [size]="13" />
                  </button>
                </li>
              }
            </ol>
            <div class="line">
              <button type="button" class="outline" (click)="addItem()">+ Schritt</button>
              <span class="grow"></span>
              <button type="submit" class="primary" [disabled]="rItems().length === 0">
                Testreihe speichern
              </button>
            </div>
            @if (rError(); as e) {
              <p class="error" role="alert">{{ e }}</p>
            }
          </form>
        </section>
      </div>
    }

    @if (deleteSchedule(); as id) {
      <app-confirm-dialog
        title="Zeitplan löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="deleteSchedule.set(null); store.deleteSchedule(id)"
        (cancelled)="deleteSchedule.set(null)"
      >
        <p>Der Zeitplan wird entfernt; seine Messungen bleiben in der Historie.</p>
      </app-confirm-dialog>
    }
    @if (deleteSeries(); as id) {
      <app-confirm-dialog
        title="Testreihe löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="deleteSeries.set(null); store.deleteSeries(id)"
        (cancelled)="deleteSeries.set(null)"
      >
        <p>Die Testreihe wird entfernt; ihre Messungen bleiben in der Historie.</p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    .notice {
      margin: 0 0 12px;
      border-color: var(--info);
    }
    .columns {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      align-items: start;
    }
    .list {
      list-style: none;
      margin: 0 0 12px;
      padding: 0;
    }
    .list > li {
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
    }
    .line {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .grow {
      flex: 1;
    }
    .new {
      display: grid;
      gap: 8px;
    }
    .new h3 {
      font-size: 12px;
    }
    .new label {
      display: grid;
      gap: 3px;
    }
    .new label span {
      font-size: 12px;
      font-weight: 600;
    }
    .interval {
      grid-template-columns: 1fr auto;
    }
    .interval span {
      grid-column: 1 / -1;
    }
    .steps {
      margin: 0;
      padding-left: 20px;
      display: grid;
      gap: 6px;
    }
    .steps li {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .steps input {
      min-width: 0;
      flex: 1;
    }
    .run {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    .error {
      color: var(--danger);
      margin: 0;
    }
  `,
})
export class AutomationTab {
  protected readonly store = inject(SpeedTestStore);
  protected readonly icons = { trash: Trash2, up: ArrowUp, down: ArrowDown };
  protected readonly time = formatDateTime;
  protected readonly interval = intervalText;

  protected readonly sName = signal('');
  protected readonly sProfile = signal<number | null>(null);
  protected readonly sProfileId = computed(
    () => this.sProfile() ?? this.store.profiles()[0]?.id ?? null,
  );
  protected readonly sLocation = signal('');
  protected readonly sEvery = signal('60');
  protected readonly sUnit = signal<IntervalUnit>('min');
  protected readonly sError = signal<string | null>(null);
  protected readonly deleteSchedule = signal<number | null>(null);

  protected readonly rName = signal('');
  protected readonly rPause = signal('10');
  protected readonly rItems = signal<SeriesItem[]>([]);
  protected readonly rError = signal<string | null>(null);
  protected readonly deleteSeries = signal<number | null>(null);
  protected readonly seriesBusy = computed(() => {
    const run = this.store.seriesRun();
    return (
      !!this.store.running() || (!!run && (run.status === 'running' || run.status === 'pausing'))
    );
  });

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected profileName(id: number): string {
    return this.store.profiles().find((p) => p.id === id)?.name ?? `Profil ${id}`;
  }

  protected runText(status: string): string {
    return (
      (
        {
          running: 'misst',
          pausing: 'Pause',
          finished: 'fertig',
          stopped: 'abgebrochen',
          failed: 'fehlgeschlagen',
        } as Record<string, string>
      )[status] ?? status
    );
  }

  protected async saveSchedule(): Promise<void> {
    const minutes = intervalMinutes(this.sEvery(), this.sUnit());
    const profileId = this.sProfileId();
    if (!this.sName().trim() || minutes === null || profileId === null) {
      this.sError.set('Name, Profil und ein Intervall zwischen 1 Minute und 7 Tagen angeben');
      return;
    }
    const error = await this.store.saveSchedule({
      id: null,
      name: this.sName().trim(),
      profileId,
      location: this.sLocation().trim() || null,
      intervalMins: minutes,
      enabled: true,
    });
    this.sError.set(error ? describeError(error) : null);
    if (!error) this.sName.set('');
  }

  protected addItem(): void {
    const first = this.store.profiles()[0];
    if (first) this.rItems.update((items) => [...items, emptyItem(first.id)]);
  }

  protected setItem(index: number, change: Partial<SeriesItem>): void {
    this.rItems.update((items) =>
      items.map((item, i) => (i === index ? { ...item, ...change } : item)),
    );
  }

  protected move(index: number, step: -1 | 1): void {
    this.rItems.update((items) => moveItem(items, index, step));
  }

  protected removeItem(index: number): void {
    this.rItems.update((items) => items.filter((_, i) => i !== index));
  }

  protected async saveSeries(): Promise<void> {
    const pause = Number(this.rPause());
    if (!this.rName().trim() || !Number.isInteger(pause) || pause < 0 || pause > 3600) {
      this.rError.set('Name und eine Pause zwischen 0 und 3600 s angeben');
      return;
    }
    const error = await this.store.saveSeries({
      id: null,
      name: this.rName().trim(),
      pauseSecs: pause,
      items: this.rItems(),
    });
    this.rError.set(error ? describeError(error) : null);
    if (!error) {
      this.rName.set('');
      this.rItems.set([]);
    }
  }
}
