import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RotateCw, Square, Trash2, X } from 'lucide';
import { ActionService } from '../core/actions/action.service';
import { ProcessStore } from '../core/state/process.store';
import { DataColumn, DataTable } from '../shared/data-table';
import { Icon } from '../shared/icon';
import { StatusBadge } from '../shared/status-badge';
import { TextViewer } from '../shared/text-viewer';
import { ProcessRow, outputText, processRows, stateKind, stateText } from './process-logic';

/**
 * The processes of the process manager: the list on the left (GuiExpert Table), the output of the
 * chosen one on the right (editlicious, read-only), with stop and restart.
 */
@Component({
  selector: 'app-process-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, Icon, StatusBadge, TextViewer],
  host: { role: 'region', 'aria-label': 'Prozesse' },
  template: `
    <header>
      <h2>Prozesse</h2>
      <span class="dim"
        >{{ store.running().length }} laufend · {{ store.processes().length }} gesamt</span
      >
      <span class="grow"></span>
      <button type="button" [disabled]="finished() === 0" (click)="store.clearFinished()">
        <app-icon [icon]="icons.trash" [size]="14" /> Beendete entfernen
      </button>
      <button
        type="button"
        aria-label="Prozesse schließen"
        [title]="actions.hint('TOGGLE_PROCESSES')"
        (click)="actions.run('TOGGLE_PROCESSES')"
      >
        <app-icon [icon]="icons.close" [size]="14" />
      </button>
    </header>
    @if (store.processes().length === 0) {
      <p class="empty dim">
        Noch kein Prozess gestartet. Hier erscheinen TShark, Nmap und iPerf3, sobald sie laufen –
        auch die kurzen Aufrufe der Werkzeug-Erkennung.
      </p>
    } @else {
      <div class="body">
        <app-data-table
          class="list"
          [rows]="rows()"
          [columns]="columns"
          (rowClicked)="store.select($event.id)"
        />
        <section class="detail" aria-label="Ausgabe">
          @if (store.selected(); as process) {
            <div class="bar">
              <app-status-badge [kind]="kind(process)">{{ text(process) }}</app-status-badge>
              <code class="mono" [title]="process.commandLine">{{ process.commandLine }}</code>
              <button
                type="button"
                [disabled]="process.state !== 'running'"
                (click)="store.stop(process.id)"
              >
                <app-icon [icon]="icons.stop" [size]="13" /> Stoppen
              </button>
              <button type="button" (click)="store.restart(process.id)">
                <app-icon [icon]="icons.restart" [size]="13" /> Neu starten
              </button>
            </div>
            @if (process.error) {
              <p class="error" role="alert">{{ process.error }}</p>
            }
            <app-text-viewer
              class="output"
              label="Ausgabe des Prozesses"
              [text]="output()"
              [follow]="process.state === 'running'"
            />
          } @else {
            <p class="empty dim">Einen Prozess wählen, um seine Ausgabe zu sehen.</p>
          }
        </section>
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg-app);
    }
    header {
      display: flex;
      align-items: center;
      gap: 10px;
      height: 32px;
      padding: 0 10px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border);
    }
    h2 {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .grow {
      flex: 1;
    }
    button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(420px, 46%) 1fr;
      gap: 8px;
      padding: 8px;
    }
    .list {
      height: 100%;
    }
    .detail {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 4px 8px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border);
    }
    code {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      color: var(--text-dim);
    }
    .output {
      flex: 1;
    }
    .error {
      margin: 0;
      padding: 4px 8px;
      color: var(--danger);
    }
    .empty {
      margin: auto;
      padding: 16px;
      max-width: 520px;
      text-align: center;
    }
  `,
})
export class ProcessPanel {
  protected readonly store = inject(ProcessStore);
  protected readonly actions = inject(ActionService);

  protected readonly icons = { stop: Square, restart: RotateCw, trash: Trash2, close: X };
  protected readonly kind = stateKind;
  protected readonly text = stateText;
  protected readonly columns: readonly DataColumn<ProcessRow>[] = [
    { property: 'label', label: 'Prozess' },
    { property: 'tool', label: 'Werkzeug', width: 90 },
    { property: 'state', label: 'Zustand', width: 140 },
    { property: 'started', label: 'Start', width: 80 },
    { property: 'duration', label: 'Dauer', width: 90 },
    { property: 'pid', label: 'PID', width: 70 },
  ];

  protected readonly rows = computed(() => processRows(this.store.processes()));
  protected readonly finished = computed(
    () => this.store.processes().length - this.store.running().length,
  );
  protected readonly output = computed(() => outputText(this.store.output(), this.store.dropped()));
}
