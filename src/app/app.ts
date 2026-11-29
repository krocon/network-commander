import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { isActionId } from './core/actions/action-catalog';
import { ActionService } from './core/actions/action.service';
import { BackendApi } from './core/api/backend-api';
import { SettingsService } from './core/settings/settings.service';
import { SystemStore } from './core/state/system.store';
import { ThemeService } from './core/theme/theme.service';
import { LanStore } from './features/lan/lan.store';
import { ThemePickerComponent } from './features/themes/theme-picker';

/**
 * The shell: the page of the route and the colour scheme picker. It starts the stores, gives the
 * global actions their handlers and scans once at the start when the settings say so.
 */
@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, ThemePickerComponent],
  template: `
    <main id="main" tabindex="-1"><router-outlet /></main>
    @if (theme.pickerOpen()) {
      @defer {
        <app-theme-picker (closed)="theme.pickerOpen.set(false)" />
      }
    }
  `,
  styles: `
    :host {
      display: block;
      height: 100vh;
      min-width: 0;
    }
    main {
      height: 100%;
      outline: none;
    }
  `,
})
export class App {
  protected readonly theme = inject(ThemeService);
  private readonly settings = inject(SettingsService);
  private readonly router = inject(Router);
  private readonly lan = inject(LanStore);
  private readonly system = inject(SystemStore);
  private readonly api = inject(BackendApi);
  private autoScanDone = false;

  constructor() {
    const actions = inject(ActionService);
    const off = actions.register({
      SCAN_START: () => {
        if (!this.lan.running()) void this.lan.start();
      },
      SCAN_STOP: () => void this.lan.stop(),
      CLEAR: () => void this.lan.clear(),
      COLOR_SCHEME: () => this.theme.pickerOpen.set(true),
      OPEN_SETTINGS: () => void this.router.navigate(['/settings']),
    });
    // entries of the native menu run the action of the same id
    const menu = this.api.onMenuAction((id) => {
      if (isActionId(id)) actions.run(id);
    });
    inject(DestroyRef).onDestroy(() => {
      off();
      void menu.then((unsubscribe) => unsubscribe());
    });

    const ready = Promise.all([this.system.init(), this.lan.init()]);
    // one scan at the start, once settings, system and the last state are in
    effect(() => {
      if (!this.settings.loaded() || this.autoScanDone) return;
      this.autoScanDone = true;
      const wanted = this.settings.settings().scanOnStart;
      void ready.then(() => {
        const supported = this.system.info()?.scanSupported ?? false;
        if (wanted && supported && this.api.available && this.lan.state().phase === 'idle') {
          void this.lan.start();
        }
      });
    });
  }
}
