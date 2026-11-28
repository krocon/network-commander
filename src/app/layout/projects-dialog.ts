import { ChangeDetectionStrategy, Component, inject, output, signal } from '@angular/core';
import { describeError } from '../core/errors/app-error';
import { Project, ProjectDraft } from '../core/models/project.models';
import { ProjectsStore } from '../core/state/projects.store';
import { MonitoringStore } from '../features/monitoring/monitoring.store';
import { ConfirmDialog } from '../shared/confirm-dialog';

const COLORS = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'chart-8',
];

/** Projects: switch, create, rename, assign Zabbix servers, delete (records move to Standard). */
@Component({
  selector: 'app-projects-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog],
  template: `
    <app-confirm-dialog
      title="Projekte & Profile"
      confirmLabel="Schließen"
      [showCancel]="false"
      (confirmed)="closed.emit()"
      (cancelled)="closed.emit()"
    >
      <ul class="list">
        @for (p of store.projects(); track p.id) {
          <li [class.active]="p.id === store.activeId()">
            <span
              class="dot"
              [style.background]="p.colorToken ? 'var(--' + p.colorToken + ')' : null"
            ></span>
            <span class="name">{{ p.name }}</span>
            <span class="dim small"
              >{{ p.scanCount }} Scans · {{ p.speedTestCount }} Tests ·
              {{ p.captureCount }} Mitschnitte</span
            >
            @if (p.id !== store.activeId()) {
              <button type="button" class="outline" (click)="store.activate(p.id)">Wechseln</button>
            } @else {
              <span class="small">aktiv</span>
            }
            <button type="button" class="outline" (click)="edit(p)">Bearbeiten</button>
            @if (!p.isDefault) {
              <button type="button" class="outline" (click)="deleting.set(p)">Löschen</button>
            }
          </li>
        }
      </ul>

      <h3>{{ draft().id === null ? 'Neues Projekt' : 'Projekt bearbeiten' }}</h3>
      <div class="form">
        <label
          ><span class="dim">Name</span>
          <input
            type="text"
            maxlength="80"
            [value]="draft().name"
            (input)="set({ name: $any($event.target).value })"
        /></label>
        <label
          ><span class="dim">Beschreibung</span>
          <input
            type="text"
            maxlength="500"
            [value]="draft().description ?? ''"
            (input)="set({ description: $any($event.target).value || null })"
        /></label>
        <fieldset>
          <legend class="dim">Farbe</legend>
          <label class="color"
            ><input
              type="radio"
              name="project-color"
              [checked]="draft().colorToken === null"
              (change)="set({ colorToken: null })"
            />keine</label
          >
          @for (c of colors; track c) {
            <label class="color"
              ><input
                type="radio"
                name="project-color"
                [checked]="draft().colorToken === c"
                (change)="set({ colorToken: c })"
              /><span class="dot" [style.background]="'var(--' + c + ')'"></span
              ><span class="sr-only">{{ c }}</span></label
            >
          }
        </fieldset>
        @if (monitoring.servers().length) {
          <fieldset>
            <legend class="dim">Zabbix-Server (ohne Auswahl: in allen Projekten)</legend>
            @for (z of monitoring.servers(); track z.id) {
              <label class="check"
                ><input
                  type="checkbox"
                  [checked]="draft().zabbixServerIds.includes(z.id)"
                  (change)="toggleServer(z.id, $any($event.target).checked)"
                />{{ z.name }}</label
              >
            }
          </fieldset>
        }
        <div class="buttons">
          <button type="button" (click)="save()">
            {{ draft().id === null ? 'Anlegen' : 'Speichern' }}
          </button>
          @if (draft().id !== null) {
            <button type="button" class="outline" (click)="reset()">Neues Projekt</button>
          }
        </div>
        @if (error(); as e) {
          <p class="error" role="alert">{{ e }}</p>
        }
      </div>
    </app-confirm-dialog>
    @if (deleting(); as p) {
      <app-confirm-dialog
        [title]="'Projekt „' + p.name + '“ löschen?'"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="remove(p)"
        (cancelled)="deleting.set(null)"
      >
        <p>
          Die {{ p.scanCount }} Scans, {{ p.speedTestCount }} Speed Tests und
          {{ p.captureCount }} Mitschnitte des Projekts wandern ins Projekt „Standard“. Gelöscht
          wird nur das Projekt selbst.
        </p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    .list {
      list-style: none;
      margin: 0 0 10px;
      padding: 0;
      display: grid;
      gap: 4px;
      max-height: 220px;
      overflow: auto;
    }
    .list li {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .list li.active .name {
      font-weight: 600;
    }
    .name {
      flex: 1;
    }
    .small {
      font-size: 11px;
    }
    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      border: 1px solid var(--border);
      display: inline-block;
    }
    h3 {
      font-size: 12px;
      margin: 10px 0 4px;
    }
    .form {
      display: grid;
      gap: 8px;
    }
    .form label {
      display: grid;
      gap: 2px;
    }
    fieldset {
      border: 1px solid var(--border);
      border-radius: 6px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .form label.color,
    .form label.check {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .buttons {
      display: flex;
      gap: 6px;
    }
    .error {
      color: var(--danger);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
  `,
})
export class ProjectsDialog {
  protected readonly store = inject(ProjectsStore);
  protected readonly monitoring = inject(MonitoringStore);
  readonly closed = output<void>();
  protected readonly colors = COLORS;
  protected readonly draft = signal<ProjectDraft>(empty());
  protected readonly error = signal<string | null>(null);
  protected readonly deleting = signal<Project | null>(null);

  constructor() {
    void this.store.load();
    void this.monitoring.init();
  }

  protected set(change: Partial<ProjectDraft>): void {
    this.draft.update((d) => ({ ...d, ...change }));
  }

  protected toggleServer(id: number, on: boolean): void {
    this.draft.update((d) => ({
      ...d,
      zabbixServerIds: on
        ? [...d.zabbixServerIds.filter((x) => x !== id), id]
        : d.zabbixServerIds.filter((x) => x !== id),
    }));
  }

  protected edit(p: Project): void {
    this.error.set(null);
    this.draft.set({
      id: p.id,
      name: p.name,
      description: p.description,
      colorToken: p.colorToken,
      zabbixServerIds: [...p.zabbixServerIds],
    });
  }

  protected reset(): void {
    this.error.set(null);
    this.draft.set(empty());
  }

  protected async save(): Promise<void> {
    const err = await this.store.save(this.draft());
    this.error.set(err ? describeError(err) : null);
    if (!err) this.draft.set(empty());
  }

  protected async remove(p: Project): Promise<void> {
    const err = await this.store.remove(p.id);
    this.deleting.set(null);
    this.error.set(err ? describeError(err) : null);
  }
}

function empty(): ProjectDraft {
  return { id: null, name: '', description: null, colorToken: null, zabbixServerIds: [] };
}
