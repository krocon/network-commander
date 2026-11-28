import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Download, FolderOpen, RefreshCw, SquareTerminal, Undo2, X } from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { describeError } from '../../core/errors/app-error';
import { ToolId } from '../../core/models/models';
import { SettingsService } from '../../core/settings/settings.service';
import { ProcessStore } from '../../core/state/process.store';
import { SystemStore } from '../../core/state/system.store';
import { ToolsStore, installFinished } from '../../core/state/tools.store';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { DataColumn, DataTable, tableHeight } from '../../shared/data-table';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import { ZabbixServers } from '../monitoring/zabbix-servers';
import { CopyButton } from './copy-button';
import {
  ConfirmSummary,
  TOOL_FACTS,
  TOOL_NAMES,
  ToolRow,
  buildConfirmSummary,
  installHint,
  installRunSummary,
  installStepKind,
  installStepLabel,
  installableSteps,
  manualSteps,
  postInstallNotes,
  stepFor,
  terminalCommands,
  toolKind,
  toolRows,
  toolState,
} from './integrations-logic';

/** The open confirmation: what it asks and what confirming starts. */
interface PendingInstall {
  readonly title: string;
  readonly summary: ConfirmSummary;
}

/**
 * Tools & Integrations: what is installed, which version, where each tool is taken from, and
 * installing missing ones with the system package manager (only after a confirmation).
 */
@Component({
  selector: 'app-integrations-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, CopyButton, DataTable, Icon, StatusBadge, ZabbixServers],
  host: { class: 'page' },
  template: `
    <header>
      <h1>Tools & Integrations</h1>
      <span class="dim">{{ store.availableCount() }} von {{ store.tools().length }} verfügbar</span>
      <span class="grow"></span>
      <button
        type="button"
        class="outline"
        [disabled]="store.busy()"
        [title]="actions.hint('DETECT_TOOLS')"
        (click)="store.detect()"
      >
        <app-icon [icon]="icons.refresh" [size]="14" />
        {{ store.busy() ? 'Wird geprüft …' : 'Neu erkennen' }}
      </button>
      @if (store.installing()) {
        <button
          type="button"
          class="outline stop"
          [disabled]="store.installStatus()?.cancelPending"
          (click)="store.stopInstall()"
        >
          <app-icon [icon]="icons.stop" [size]="14" />
          {{
            store.installStatus()?.cancelPending
              ? 'Abbruch angefordert …'
              : 'Installation abbrechen'
          }}
        </button>
      } @else if (installable().length) {
        <button type="button" class="primary" (click)="askAll()">
          <app-icon [icon]="icons.install" [size]="14" />
          Alle fehlenden installieren ({{ installable().length }})
        </button>
      }
    </header>

    @if (store.error(); as error) {
      <p class="error" role="alert">Erkennung nicht möglich: {{ describe(error) }}</p>
    }
    @if (store.installError(); as error) {
      <p class="error" role="alert">Installation nicht möglich: {{ describe(error) }}</p>
    }
    @if (store.planError(); as error) {
      <p class="error" role="alert">Installationsplan nicht verfügbar: {{ describe(error) }}</p>
    }

    <app-data-table
      class="table"
      [style.height.px]="height()"
      [rows]="rows()"
      [columns]="columns"
      (rowClicked)="select($event.id)"
    />

    @if (store.shownRun(); as run) {
      <section class="card run" aria-labelledby="install-run-title">
        <h2 id="install-run-title">Installation</h2>
        <p role="status">{{ runSummary(run) }}</p>
        <ul class="results">
          @for (result of run.results; track result.tool) {
            <li>
              <span class="name">{{ names[result.tool] }}</span>
              <app-status-badge [kind]="stepKind(result.state)">
                {{ stepLabel(result.state) }}
              </app-status-badge>
              @if (result.message) {
                <span [class.error]="result.state === 'failed'">{{ result.message }}</span>
              }
              <span class="grow"></span>
              @if (result.processId !== null) {
                <button type="button" class="outline" (click)="showOutput(result.processId)">
                  <app-icon [icon]="icons.terminal" [size]="14" /> Ausgabe im Prozess-Panel
                </button>
              }
            </li>
          }
        </ul>
        @if (finished(run) && notes().length) {
          <h3>Noch von Hand zu tun</h3>
          <ul class="notes">
            @for (note of notes(); track note) {
              <li>{{ note }}</li>
            }
          </ul>
        }
        @if (finished(run)) {
          <div class="foot">
            <button type="button" class="outline" (click)="store.dismissInstall()">
              <app-icon [icon]="icons.close" [size]="14" /> Schließen
            </button>
          </div>
        }
      </section>
    }

    @if (terminal(); as commands) {
      @if (commands.length || store.installPlan()?.fallbackHint) {
        <section class="card terminal" aria-labelledby="install-terminal-title">
          <h2 id="install-terminal-title">Im Terminal installieren</h2>
          @if (store.installPlan()?.fallbackHint; as hint) {
            <p>{{ hint }}</p>
          }
          @for (c of commands; track c.key) {
            <div class="command">
              <span class="label">{{ c.label }}</span>
              <code class="mono cmd">{{ c.command }}</code>
              <app-copy-button [text]="c.command" [what]="c.label" />
            </div>
          }
        </section>
      }
    }

    @if (selected(); as tool) {
      <section class="card detail" [attr.aria-label]="tool.name">
        <h2>{{ tool.name }}</h2>
        <dl>
          <dt>Zustand</dt>
          <dd>
            <app-status-badge [kind]="kind(tool)">{{ state(tool) }}</app-status-badge>
            @if (tool.error) {
              <span class="error"> {{ tool.error }}</span>
            }
          </dd>
          <dt>Aufgabe</dt>
          <dd>{{ facts(tool.id).purpose }}</dd>
          <dt>Version</dt>
          <dd>{{ tool.version ?? '–' }}</dd>
          <dt>Programmdatei</dt>
          <dd class="mono">{{ tool.executablePath ?? '–' }}</dd>
          <dt>Zuletzt geprüft</dt>
          <dd>{{ time(tool.checkedAt) }}</dd>
        </dl>

        <form class="path" (submit)="$event.preventDefault(); savePath(tool.id, path.value)">
          <label [for]="'path-' + tool.id">Eigener Pfad zur Programmdatei</label>
          <div class="row">
            <input
              #path
              type="text"
              class="mono"
              spellcheck="false"
              autocomplete="off"
              [id]="'path-' + tool.id"
              [value]="tool.customPath ?? ''"
              [class.invalid]="pathError() !== null"
              [attr.aria-describedby]="'path-help-' + tool.id"
              placeholder="leer = automatisch suchen (PATH und übliche Ordner)"
            />
            <button type="button" class="outline" (click)="browse(path)">
              <app-icon [icon]="icons.folder" [size]="14" /> Durchsuchen …
            </button>
            <button type="submit" class="primary">Übernehmen</button>
            <button
              type="button"
              class="outline"
              [disabled]="tool.customPath === null"
              (click)="path.value = ''; savePath(tool.id, '')"
            >
              <app-icon [icon]="icons.reset" [size]="14" /> Automatisch
            </button>
          </div>
          <p class="dim" [id]="'path-help-' + tool.id">
            Die Datei muss wie das Werkzeug heißen und ausführbar sein. Sie wird nur mit
            <code class="mono">--version</code> gestartet.
          </p>
          @if (pathError(); as message) {
            <p class="error" role="alert">{{ message }}</p>
          }
        </form>

        @if (!tool.available) {
          <div class="install">
            <h3>Installieren</h3>
            @if (step(tool.id); as step) {
              @if (step.eligibility !== 'manual_terminal') {
                <p class="row">
                  <button
                    type="button"
                    class="primary"
                    [disabled]="store.installing()"
                    (click)="askOne(tool.id)"
                  >
                    <app-icon [icon]="icons.install" [size]="14" /> {{ tool.name }} installieren
                  </button>
                  @if (step.eligibility === 'elevated_prompt') {
                    <span class="dim">Fordert Administratorrechte des Systems an.</span>
                  }
                </p>
              } @else if (step.reason) {
                <p>{{ step.reason }}</p>
              }
              <p class="command">
                <code class="mono cmd">{{ step.displayCommand }}</code>
                <app-copy-button [text]="step.displayCommand" [what]="tool.name" />
              </p>
              @if (step.postInstallNote; as note) {
                <p class="dim">Danach: {{ note }}</p>
              }
            } @else if (hint(tool.id); as command) {
              <p class="command">
                Üblicher Weg auf diesem System: <code class="mono cmd">{{ command }}</code>
                <app-copy-button [text]="command" [what]="tool.name" />
              </p>
            }
            <p>
              Offizielle Quelle: <span class="mono">{{ facts(tool.id).homepage }}</span>
            </p>
          </div>
        }
        @if (facts(tool.id).note; as note) {
          <p class="dim">{{ note }}</p>
        }
      </section>
    }

    <section class="card zabbix" aria-label="Zabbix">
      <app-zabbix-servers />
    </section>

    @if (pending(); as p) {
      <app-confirm-dialog
        [title]="p.title"
        confirmLabel="Installieren"
        (confirmed)="install(p.summary)"
        (cancelled)="pending.set(null)"
      >
        <p>
          Paketmanager: <span class="mono">{{ p.summary.managerLabel }}</span>
        </p>
        <p>Nacheinander ausgeführt (ein Prozess je Paket, ohne Shell):</p>
        <ul class="packages">
          @for (pkg of p.summary.packages; track pkg.packageId) {
            <li>
              <strong>{{ pkg.toolNames }}</strong>
              @if (pkg.sharedNote) {
                <span class="dim"> – {{ pkg.sharedNote }}</span>
              }
              <code class="mono cmd">{{ pkg.command }}</code>
            </li>
          }
        </ul>
        @if (p.summary.requiresAdmin) {
          <p class="warn">
            ⚠ Das System fragt nach Administratorrechten (Windows: UAC-Dialog, Linux: Passwort über
            Polkit, je Paket einmal).
          </p>
        }
        @if (p.summary.skippedManual.length) {
          <p>
            Nicht dabei, weil nur im Terminal möglich:
            {{ skippedNames(p.summary) }}. Den Befehl dafür unter „Im Terminal installieren“
            kopieren.
          </p>
        }
        @for (note of p.summary.notes; track note) {
          <p class="dim">Danach von Hand: {{ note }}</p>
        }
        <p class="dim">Die Ausgabe steht im Prozess-Panel; je Paket höchstens 15 Minuten.</p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    .table {
      margin-bottom: 14px;
    }
    .detail,
    .zabbix {
      margin-bottom: 14px;
    }
    dl {
      display: grid;
      grid-template-columns: 150px 1fr;
      gap: 6px 12px;
      margin: 0 0 14px;
    }
    dt {
      color: var(--text-dim);
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .path label {
      display: block;
      margin-bottom: 4px;
      font-weight: 600;
    }
    .row {
      display: flex;
      gap: 6px;
    }
    .row input {
      flex: 1;
      min-width: 0;
    }
    .row button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    p {
      margin: 6px 0 0;
    }
    .error {
      color: var(--danger);
    }
    h3 {
      font-size: 13px;
      margin-top: 14px;
    }
    .cmd {
      padding: 1px 6px;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: 4px;
      user-select: all;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    header button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    button.stop {
      color: var(--danger);
      border-color: var(--danger);
    }
    .run,
    .terminal {
      margin-bottom: 14px;
    }
    .foot {
      display: flex;
      justify-content: flex-end;
      margin-top: 10px;
    }
    .foot button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .grow {
      flex: 1;
    }
    .results,
    .notes,
    .packages {
      margin: 8px 0 0;
      padding: 0;
      list-style: none;
    }
    .results li {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 12px;
      padding: 5px 0;
      border-top: 1px solid var(--border);
    }
    .results .name {
      min-width: 90px;
      font-weight: 600;
    }
    .results button,
    .install button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .notes li {
      padding: 2px 0;
    }
    .notes li::before {
      content: '→ ';
      color: var(--text-dim);
    }
    .packages li {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 4px 8px;
      padding: 3px 0;
    }
    .command {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      margin-top: 8px;
    }
    .command .label {
      flex-basis: 100%;
      color: var(--text-dim);
    }
    p.row {
      align-items: center;
      flex-wrap: wrap;
    }
    .warn {
      color: var(--warn);
    }
  `,
})
export class IntegrationsPage {
  protected readonly store = inject(ToolsStore);
  protected readonly actions = inject(ActionService);
  private readonly system = inject(SystemStore);
  private readonly settings = inject(SettingsService);
  private readonly processes = inject(ProcessStore);

  protected readonly icons = {
    refresh: RefreshCw,
    folder: FolderOpen,
    reset: Undo2,
    install: Download,
    stop: X,
    close: X,
    terminal: SquareTerminal,
  };
  protected readonly names = TOOL_NAMES;
  protected readonly stepKind = installStepKind;
  protected readonly stepLabel = installStepLabel;
  protected readonly runSummary = installRunSummary;
  protected readonly finished = installFinished;
  protected readonly kind = toolKind;
  protected readonly state = toolState;
  protected readonly time = formatDateTime;
  protected readonly describe = describeError;
  protected readonly columns: readonly DataColumn<ToolRow>[] = [
    { property: 'name', label: 'Werkzeug', width: 120 },
    { property: 'state', label: 'Zustand', width: 130 },
    { property: 'version', label: 'Version', width: 100 },
    { property: 'path', label: 'Programmdatei' },
    { property: 'source', label: 'Pfad', width: 110 },
    { property: 'purpose', label: 'Aufgabe' },
  ];

  protected readonly rows = computed(() => toolRows(this.store.tools()));
  protected readonly height = computed(() => tableHeight(this.rows().length));
  private readonly selectedId = signal<ToolId | null>(null);
  /** The chosen tool; before a choice the first that needs attention, else the first. */
  protected readonly selected = computed(() => {
    const tools = this.store.tools();
    return (
      tools.find((t) => t.id === this.selectedId()) ??
      tools.find((t) => !t.available) ??
      tools[0] ??
      null
    );
  });
  protected readonly pathError = signal<string | null>(null);

  protected readonly installable = computed(() => installableSteps(this.store.installPlan()));
  /** `null` without a plan (nothing missing, or no backend). */
  protected readonly terminal = computed(() => {
    const plan = this.store.installPlan();
    return plan ? terminalCommands(plan) : null;
  });
  protected readonly notes = computed(() =>
    postInstallNotes(this.store.installPlan(), this.store.shownRun()),
  );
  protected readonly pending = signal<PendingInstall | null>(null);

  protected facts(id: ToolId) {
    return TOOL_FACTS[id];
  }

  protected hint(id: ToolId): string | null {
    return installHint(id, this.system.info()?.os);
  }

  protected step(id: ToolId) {
    return stepFor(this.store.installPlan(), id);
  }

  /** Every missing tool: the dialog lists those that need a terminal as skipped. */
  protected askAll(): void {
    const plan = this.store.installPlan();
    if (!plan) return;
    const missing = [...installableSteps(plan), ...manualSteps(plan)].map((s) => s.tool);
    this.ask('Fehlende Werkzeuge installieren', missing);
  }

  protected askOne(id: ToolId): void {
    this.ask(`${TOOL_NAMES[id]} installieren`, [id]);
  }

  private ask(title: string, ids: readonly ToolId[]): void {
    const plan = this.store.installPlan();
    if (!plan || this.store.installing()) return;
    const summary = buildConfirmSummary(plan, ids);
    if (summary.ids.length) this.pending.set({ title, summary });
  }

  protected async install(summary: ConfirmSummary): Promise<void> {
    this.pending.set(null);
    await this.store.installTools(summary.ids);
  }

  protected skippedNames(summary: ConfirmSummary): string {
    return summary.skippedManual.map((s) => s.toolName).join(', ');
  }

  /** The live output of an install step: the process panel, with that process chosen. */
  protected showOutput(processId: number): void {
    this.settings.update({ processPanelOpen: true });
    void this.processes.select(processId);
  }

  protected select(id: ToolId): void {
    this.selectedId.set(id);
    this.pathError.set(null);
  }

  protected async browse(input: HTMLInputElement): Promise<void> {
    const picked = await this.store.pickPath();
    if (picked) input.value = picked;
  }

  protected async savePath(id: ToolId, value: string): Promise<void> {
    this.selectedId.set(id);
    const error = await this.store.setPath(id, value.trim() || null);
    this.pathError.set(error ? describeError(error) : null);
  }
}
