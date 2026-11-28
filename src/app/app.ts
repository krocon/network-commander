import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { ActionHandler, ActionService } from './core/actions/action.service';
import { ActionId } from './core/actions/action-catalog';
import { NAV_ITEMS } from './core/navigation/nav-items';
import { PROCESS_PANEL_MAX, PROCESS_PANEL_MIN } from './core/settings/settings.models';
import { SettingsService } from './core/settings/settings.service';
import { EventsStore } from './core/state/events.store';
import { ProcessStore } from './core/state/process.store';
import { ProjectsStore } from './core/state/projects.store';
import { SystemStore } from './core/state/system.store';
import { ToolsStore } from './core/state/tools.store';
import { UiStore } from './core/state/ui.store';
import { ThemeService } from './core/theme/theme.service';
import { ThemePickerComponent } from './features/themes/theme-picker';
import { NotificationPanel } from './layout/notification-panel';
import { ProcessPanel } from './layout/process-panel';
import { Sidebar } from './layout/sidebar';
import { Statusbar } from './layout/statusbar';
import { Toolbar } from './layout/toolbar';
import { SplitterComponent } from './shared/splitter';

/**
 * The shell: sidebar, toolbar, the page of the route, the right panel (notifications), the process
 * panel at the bottom and the status line. It starts the stores and gives every action its handler.
 */
@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterOutlet,
    Sidebar,
    Toolbar,
    Statusbar,
    ProcessPanel,
    NotificationPanel,
    SplitterComponent,
    ThemePickerComponent,
  ],
  template: `
    <app-sidebar />
    <div class="center">
      <app-toolbar />
      <div class="work">
        <main id="main" tabindex="-1"><router-outlet /></main>
        @if (ui.notificationsOpen()) {
          <app-notification-panel />
        }
      </div>
      @if (panelOpen()) {
        <app-splitter
          orientation="horizontal"
          pane="after"
          controls="process-panel"
          label="Höhe der Prozesse ändern"
          [size]="panelHeight()"
          [min]="panelMin"
          [max]="panelMax"
          (sizeChange)="settings.settings.update(resize($event))"
          (sizeCommit)="settings.update({ processPanelHeight: $event })"
        />
        <div id="process-panel" class="panel" [style.height.px]="panelHeight()">
          @defer {
            <app-process-panel />
          }
        </div>
      }
      <app-statusbar />
    </div>
    @if (theme.pickerOpen()) {
      @defer {
        <app-theme-picker (closed)="theme.pickerOpen.set(false)" />
      }
    }
  `,
  styles: `
    :host {
      display: flex;
      height: 100vh;
      min-width: 0;
    }
    .center {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .work {
      flex: 1;
      min-height: 0;
      display: flex;
    }
    main {
      flex: 1;
      min-width: 0;
      outline: none;
    }
    .panel {
      flex: none;
      display: flex;
      min-height: 0;
    }
    app-process-panel {
      flex: 1;
      min-width: 0;
    }
  `,
})
export class App {
  protected readonly settings = inject(SettingsService);
  protected readonly theme = inject(ThemeService);
  protected readonly ui = inject(UiStore);
  private readonly router = inject(Router);
  private readonly actions = inject(ActionService);
  private readonly tools = inject(ToolsStore);
  private readonly processes = inject(ProcessStore);
  private readonly events = inject(EventsStore);
  private readonly system = inject(SystemStore);

  protected readonly panelMin = PROCESS_PANEL_MIN;
  protected readonly panelMax = PROCESS_PANEL_MAX;
  protected readonly panelOpen = computed(() => this.settings.settings().processPanelOpen);
  protected readonly panelHeight = computed(() => this.settings.settings().processPanelHeight);

  constructor() {
    const go = Object.fromEntries(
      NAV_ITEMS.map((item) => [item.action, () => void this.router.navigate(['/', item.path])]),
    ) as Partial<Record<ActionId, ActionHandler>>;
    const off = this.actions.register({
      ...go,
      OPEN_SEARCH: () => this.ui.focusSearch(),
      COLOR_SCHEME: () => this.theme.pickerOpen.set(true),
      TOGGLE_SIDEBAR: () =>
        this.settings.update({ sidebarCollapsed: !this.settings.settings().sidebarCollapsed }),
      TOGGLE_PROCESSES: () =>
        this.settings.update({ processPanelOpen: !this.settings.settings().processPanelOpen }),
      TOGGLE_NOTIFICATIONS: () => this.toggleNotifications(),
      DETECT_TOOLS: () => void this.tools.detect(),
      OPEN_SETTINGS: () => void this.router.navigate(['/settings']),
    });
    inject(DestroyRef).onDestroy(off);

    // the backend files new records under the stored project
    void inject(ProjectsStore).init();

    // processes first: the detection below starts some
    void this.processes
      .init()
      .then(() => Promise.all([this.events.init(), this.system.init(), this.tools.init()]))
      .then(() => this.tools.detect());
  }

  /** While dragging: the new height on screen, stored only at the end of the drag. */
  protected resize(height: number) {
    return <T extends { processPanelHeight: number }>(s: T): T => ({
      ...s,
      processPanelHeight: height,
    });
  }

  private toggleNotifications(): void {
    const open = !this.ui.notificationsOpen();
    this.ui.notificationsOpen.set(open);
    // what was on screen counts as read once the panel closes
    if (!open) void this.events.markAllRead();
  }
}
