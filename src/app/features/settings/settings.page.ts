import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ArrowLeft, Palette } from 'lucide';
import { ACTION_IDS } from '../../core/actions/action-catalog';
import { ActionService } from '../../core/actions/action.service';
import { SettingsService } from '../../core/settings/settings.service';
import { SystemStore } from '../../core/state/system.store';
import { ThemeService } from '../../core/theme/theme.service';
import { Icon } from '../../shared/icon';
import { DEVICE_COLUMNS } from '../lan/lan-logic';
import { LanStore } from '../lan/lan.store';

/** Settings: scan, columns, colour scheme, shortcuts and facts about the installation. */
@Component({
  selector: 'app-settings-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink],
  host: { class: 'page' },
  template: `
    <header>
      <a class="back" routerLink="/" aria-label="Zurück zur Geräteliste">
        <app-icon [icon]="back" [size]="16" /> Zurück
      </a>
      <h1>Einstellungen</h1>
    </header>

    <section class="card" aria-label="Scan">
      <h2>Scan</h2>
      <div class="line">
        <label>
          <input
            type="checkbox"
            [checked]="settings.settings().scanOnStart"
            (change)="settings.update({ scanOnStart: $any($event.target).checked })"
          />
          Beim Start der App automatisch scannen
        </label>
      </div>
      <div class="line">
        <label>
          <input
            type="checkbox"
            [checked]="settings.settings().scanPorts"
            (change)="settings.update({ scanPorts: $any($event.target).checked })"
          />
          Gängige TCP-Ports prüfen (22 Ports, kurzer Verbindungsversuch je Gerät)
        </label>
      </div>
      <p class="dim">
        Schnittstelle und Teilbereich wählst du im Dialog „Bereich“ der Werkzeugleiste. Ohne Wahl
        wird das Netz der Standard-Route gescannt, ab /22 ganz, größere Netze im /24 um die eigene
        Adresse. Alle Abfragen (Ping, ARP, DNS, mDNS, NetBIOS, TCP) bleiben im lokalen Netz; die App
        fragt keinen Dienst im Internet.
      </p>
    </section>

    <section class="card" aria-label="Spalten">
      <h2>Spalten der Geräteliste</h2>
      <div class="columns">
        @for (column of columns; track column.property) {
          <label>
            <input
              type="checkbox"
              [checked]="!hidden().has(column.property)"
              (change)="toggleColumn(column.property)"
            />
            {{ column.label }}
          </label>
        }
      </div>
    </section>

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
          <dt>Einstellungen</dt>
          <dd class="mono">{{ info.settingsPath }}</dd>
        </dl>
        <p class="dim">
          Gespeichert werden nur die Einstellungen und die Namen und Kommentare, die du Geräten
          gibst. Scan-Ergebnisse bleiben im Speicher.
        </p>
      } @else {
        <p class="dim">Ohne Desktop-Backend sind keine Angaben verfügbar.</p>
      }
    </section>
  `,
  styles: `
    header a.back {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--accent);
      text-decoration: none;
    }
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
    .columns {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px 12px;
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
  protected readonly lan = inject(LanStore);
  private readonly theme = inject(ThemeService);

  protected readonly palette = Palette;
  protected readonly back = ArrowLeft;
  protected readonly actionIds = ACTION_IDS;
  protected readonly columns = DEVICE_COLUMNS;
  protected readonly hidden = computed(() => new Set(this.settings.settings().hiddenColumns));
  protected readonly followsSystem = computed(() => this.theme.selection().mode === 'system');
  protected readonly schemeName = computed(
    () => this.theme.active()?.name ?? this.theme.activeId(),
  );

  protected setFollow(follow: boolean): void {
    if (follow) this.theme.followSystem();
    else this.theme.select(this.theme.activeId());
  }

  /** Shows or hides a column; the last visible one stays. */
  protected toggleColumn(property: string): void {
    const hidden = new Set(this.hidden());
    if (hidden.has(property)) hidden.delete(property);
    else if (this.columns.length - hidden.size > 1) hidden.add(property);
    this.settings.update({ hiddenColumns: [...hidden] });
  }
}
