import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Palette } from 'lucide';
import { ACTION_IDS } from '../../core/actions/action-catalog';
import { ActionService } from '../../core/actions/action.service';
import { SettingsService } from '../../core/settings/settings.service';
import { SystemStore } from '../../core/state/system.store';
import { ThemeService } from '../../core/theme/theme.service';
import { Icon } from '../../shared/icon';

/** Settings: colour scheme, layout, shortcuts and facts about the installation. */
@Component({
  selector: 'app-settings-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'page' },
  template: `
    <header><h1>Settings</h1></header>

    <section class="card" aria-label="Darstellung">
      <h2>Darstellung</h2>
      <div class="line">
        <span>Farbschema</span>
        <strong>{{ schemeName() }}</strong>
        <span class="dim">{{ followsSystem() ? 'folgt dem System' : 'fest gewählt' }}</span>
        <button type="button" class="outline" (click)="actions.run('COLOR_SCHEME')">
          <app-icon [icon]="palette" [size]="14" /> Farbschema wählen …
        </button>
      </div>
      <div class="line">
        <label>
          <input
            type="checkbox"
            [checked]="followsSystem()"
            (change)="setFollow($any($event.target).checked)"
          />
          Hell/Dunkel dem Betriebssystem folgen
        </label>
      </div>
      <div class="line">
        <label>
          <input
            type="checkbox"
            [checked]="settings.settings().sidebarCollapsed"
            (change)="settings.update({ sidebarCollapsed: $any($event.target).checked })"
          />
          Seitenleiste eingeklappt (nur Symbole)
        </label>
      </div>
    </section>

    <section class="card" aria-label="Tastenkürzel">
      <h2>Tastenkürzel</h2>
      <dl class="keys">
        @for (id of actionIds; track id) {
          <dt>{{ actions.label(id) }}</dt>
          <dd>
            <kbd>{{ actions.shortcut(id) }}</kbd>
          </dd>
        }
      </dl>
    </section>

    <section class="card" aria-label="Installation">
      <h2>Installation</h2>
      @if (system.info(); as info) {
        <dl>
          <dt>Version</dt>
          <dd>{{ info.appVersion }}</dd>
          <dt>System</dt>
          <dd>{{ info.os }} ({{ info.arch }})</dd>
          <dt>Datenordner</dt>
          <dd class="mono">{{ info.dataDir }}</dd>
          <dt>Datenbank (SQLite)</dt>
          <dd class="mono">{{ info.databasePath }}</dd>
        </dl>
        <p class="dim">
          Einstellungen, Werkzeug-Pfade und Ereignisse liegen in dieser Datenbank auf diesem
          Rechner. Es gibt keine Cloud-Anbindung.
        </p>
      } @else {
        <p class="dim">Ohne Desktop-Backend sind keine Angaben verfügbar.</p>
      }
    </section>
  `,
  styles: `
    .card {
      margin-bottom: 14px;
      max-width: 860px;
    }
    .line {
      display: flex;
      align-items: center;
      gap: 12px;
      min-height: 32px;
    }
    .line button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-left: auto;
    }
    label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    dl {
      display: grid;
      grid-template-columns: 220px 1fr;
      gap: 6px 12px;
      margin: 0;
    }
    dl.keys {
      grid-template-columns: 300px 1fr;
    }
    dt {
      color: var(--text-dim);
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    kbd {
      font: 12px var(--font-mono);
      padding: 1px 6px;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: 4px;
    }
    p {
      margin: 10px 0 0;
    }
  `,
})
export class SettingsPage {
  protected readonly settings = inject(SettingsService);
  protected readonly system = inject(SystemStore);
  protected readonly actions = inject(ActionService);
  private readonly theme = inject(ThemeService);

  protected readonly palette = Palette;
  protected readonly actionIds = ACTION_IDS;
  protected readonly followsSystem = computed(() => this.theme.selection().mode === 'system');
  protected readonly schemeName = computed(
    () => this.theme.active()?.name ?? this.theme.activeId(),
  );

  protected setFollow(follow: boolean): void {
    if (follow) this.theme.followSystem();
    else this.theme.select(this.theme.activeId());
  }
}
