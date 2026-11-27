import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FolderOpen, RefreshCw, Undo2 } from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { describeError } from '../../core/errors/app-error';
import { ToolId } from '../../core/models/models';
import { SystemStore } from '../../core/state/system.store';
import { ToolsStore } from '../../core/state/tools.store';
import { DataColumn, DataTable, tableHeight } from '../../shared/data-table';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import {
  TOOL_FACTS,
  ToolRow,
  installHint,
  toolKind,
  toolRows,
  toolState,
} from './integrations-logic';

/** Tools & Integrations: what is installed, which version, and where each tool is taken from. */
@Component({
  selector: 'app-integrations-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DataTable, Icon, StatusBadge],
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
    </header>

    @if (store.error(); as error) {
      <p class="error" role="alert">Erkennung nicht möglich: {{ describe(error) }}</p>
    }

    <app-data-table
      class="table"
      [style.height.px]="height()"
      [rows]="rows()"
      [columns]="columns"
      (rowClicked)="select($event.id)"
    />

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
            <h3>Einrichten</h3>
            <p>
              Network Commander lädt und installiert nichts selbst. Offizielle Quelle:
              <span class="mono">{{ facts(tool.id).homepage }}</span>
            </p>
            @if (hint(tool.id); as command) {
              <p>
                Üblicher Weg auf diesem System: <code class="mono cmd">{{ command }}</code>
              </p>
            }
          </div>
        }
        @if (facts(tool.id).note; as note) {
          <p class="dim">{{ note }}</p>
        }
      </section>
    }

    <section class="card zabbix" aria-label="Zabbix">
      <h2>Zabbix API</h2>
      <app-status-badge kind="unknown">Noch nicht umgesetzt (Phase 5)</app-status-badge>
      <p class="dim">
        Zabbix ist kein lokales Programm, sondern ein Server: Verbindungen (URL, API-Token im
        Schlüsselbund des Betriebssystems, Verbindungstest) kommen mit dem Modul Network Monitoring.
        Bis dahin wird hier nichts gespeichert und nichts abgefragt.
      </p>
    </section>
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
    }
  `,
})
export class IntegrationsPage {
  protected readonly store = inject(ToolsStore);
  protected readonly actions = inject(ActionService);
  private readonly system = inject(SystemStore);

  protected readonly icons = { refresh: RefreshCw, folder: FolderOpen, reset: Undo2 };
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

  protected facts(id: ToolId) {
    return TOOL_FACTS[id];
  }

  protected hint(id: ToolId): string | null {
    return installHint(id, this.system.info()?.os);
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
