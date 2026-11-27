import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Terminal } from 'lucide';
import { ActionService } from '../core/actions/action.service';
import { SettingsService } from '../core/settings/settings.service';
import { ProcessStore } from '../core/state/process.store';
import { SystemStore } from '../core/state/system.store';
import { Icon } from '../shared/icon';
import { StatusBadge } from '../shared/status-badge';

/** The line at the bottom: running processes and the state of the system. */
@Component({
  selector: 'app-statusbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, StatusBadge],
  template: `
    <button
      type="button"
      [title]="actions.hint('TOGGLE_PROCESSES')"
      [attr.aria-expanded]="panelOpen()"
      (click)="actions.run('TOGGLE_PROCESSES')"
    >
      <app-icon [icon]="terminal" [size]="14" />
      <app-status-badge [kind]="running() > 0 ? 'busy' : 'unknown'">
        {{ running() === 1 ? '1 Prozess läuft' : running() + ' Prozesse laufen' }}
      </app-status-badge>
      @if (finished() > 0) {
        <span class="dim">· {{ finished() }} beendet</span>
      }
    </button>
    <span class="grow"></span>
    <app-status-badge [kind]="system.backendAvailable ? 'online' : 'offline'">
      {{ system.backendAvailable ? 'Backend verbunden' : 'Kein Desktop-Backend (Browser-Ansicht)' }}
    </app-status-badge>
    @if (system.info(); as info) {
      <span class="dim">{{ info.os }} · {{ info.arch }} · v{{ info.appVersion }}</span>
    }
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 14px;
      height: 26px;
      padding: 0 10px;
      font-size: 12px;
      background: var(--bg-panel);
      border-top: 1px solid var(--border);
    }
    .grow {
      flex: 1;
    }
    button {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 22px;
      padding: 0 6px;
    }
  `,
})
export class Statusbar {
  protected readonly actions = inject(ActionService);
  protected readonly system = inject(SystemStore);
  private readonly processes = inject(ProcessStore);
  private readonly settings = inject(SettingsService);

  protected readonly terminal = Terminal;
  protected readonly running = computed(() => this.processes.running().length);
  protected readonly finished = computed(() => this.processes.processes().length - this.running());
  protected readonly panelOpen = computed(() => this.settings.settings().processPanelOpen);
}
