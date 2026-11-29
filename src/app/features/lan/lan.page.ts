import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  Check,
  ChevronDown,
  Eraser,
  Palette,
  PanelRight,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Square,
} from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { BackendApi } from '../../core/api/backend-api';
import { I18n } from '../../core/i18n/i18n.service';
import { DETAILS_MAX, DETAILS_MIN, ScanMode } from '../../core/settings/settings.models';
import { SettingsService } from '../../core/settings/settings.service';
import { SystemStore } from '../../core/state/system.store';
import { exportFileName } from '../../shared/data-table-logic';
import { copyText } from '../../shared/clipboard';
import { ContextMenu, ContextMenuItem } from '../../shared/context-menu';
import { saveText } from '../../shared/export';
import { Icon } from '../../shared/icon';
import { SplitterComponent } from '../../shared/splitter';
import { DeviceDetail } from './device-detail';
import { addressesText, rowAddress, rowsText, selectedRows } from './copy-logic';
import { DeviceTable, MenuPoint } from './device-table';
import { LabelDialog, LabelResult } from './label-dialog';
import { PortScanDialog, PortScanResult } from './port-scan-dialog';
import { portScanSummary } from './port-scan-logic';
import { ScanSetupDialog } from './scan-setup-dialog';
import {
  DeviceRow,
  countText,
  deviceColumns,
  emptyColumns,
  devicesCsv,
  isRunning,
  phaseText,
  scanTitle,
  searchRows,
  toRows,
} from './lan-logic';
import { LanStore } from './lan.store';

type CopyAction = 'COPY_ROWS' | 'COPY_IPS';

/** How long a message stays in the status line. */
const NOTE_MS = 2500;

/**
 * The one page of the app: toolbar, the device list, the details of the chosen device on the right,
 * the status line. A scan starts with one click (or on its own when the app starts).
 */
@Component({
  selector: 'app-lan-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Icon,
    DeviceTable,
    DeviceDetail,
    LabelDialog,
    ScanSetupDialog,
    PortScanDialog,
    SplitterComponent,
    RouterLink,
    ContextMenu,
  ],
  template: `
    <header class="toolbar" role="toolbar" [attr.aria-label]="t().lan.toolbar">
      <div class="group">
        <div class="split">
          @if (lan.running()) {
            <button
              type="button"
              class="tool"
              [title]="actions.hint('SCAN_STOP')"
              (click)="lan.stop()"
            >
              <app-icon [icon]="square" [size]="18" />
              <span>{{ lan.live() ? t().lan.stopLive : t().lan.stop }}</span>
            </button>
          } @else {
            <button
              type="button"
              class="tool start"
              [title]="actions.hint('SCAN_START')"
              [disabled]="!canScan()"
              (click)="lan.start()"
            >
              <app-icon [icon]="live() ? refresh : play" [size]="18" />
              <span>{{ live() ? t().lan.liveScan : t().common.scan }}</span>
            </button>
          }
          <button
            #modeButton
            type="button"
            class="chevron"
            [title]="t().lan.chooseMode"
            [attr.aria-label]="t().lan.chooseMode"
            aria-haspopup="menu"
            [attr.aria-expanded]="modeMenu()"
            (click)="modeMenu.set(!modeMenu())"
          >
            <app-icon [icon]="chevron" [size]="14" />
          </button>
          @if (modeMenu()) {
            <div
              class="backdrop"
              tabindex="-1"
              (click)="modeMenu.set(false)"
              (keydown.escape)="modeMenu.set(false)"
            ></div>
            <div
              class="menu"
              role="menu"
              [attr.aria-label]="t().lan.mode"
              tabindex="-1"
              (keydown.escape)="modeMenu.set(false); modeButton.focus()"
            >
              <button
                type="button"
                role="menuitemradio"
                [attr.aria-checked]="!live()"
                (click)="setMode('once')"
              >
                <app-icon class="mark" [icon]="check" [size]="14" [class.off]="live()" />
                <app-icon [icon]="play" [size]="14" /> {{ t().lan.onceScan }}
              </button>
              <button
                type="button"
                role="menuitemradio"
                [attr.aria-checked]="live()"
                (click)="setMode('live')"
              >
                <app-icon class="mark" [icon]="check" [size]="14" [class.off]="!live()" />
                <app-icon [icon]="refresh" [size]="14" /> {{ t().lan.liveScan }}
              </button>
            </div>
          }
        </div>
        <button
          type="button"
          class="tool"
          [title]="actions.hint('EDIT_NAME')"
          [disabled]="!selectedRow()"
          (click)="editName()"
        >
          <app-icon [icon]="pencil" [size]="18" />
          <span>{{ t().common.name }}</span>
        </button>
        <button
          type="button"
          class="tool"
          [title]="actions.hint('CLEAR')"
          [disabled]="lan.state().devices.length === 0 && !lan.running()"
          (click)="lan.clear()"
        >
          <app-icon [icon]="eraser" [size]="18" />
          <span>{{ t().lan.clear }}</span>
        </button>
        <button
          type="button"
          class="tool"
          [title]="actions.hint('SCAN_SETUP')"
          [disabled]="!canScan()"
          (click)="openSetup()"
        >
          <app-icon [icon]="sliders" [size]="18" />
          <span>{{ t().lan.range }}</span>
        </button>
        <a class="tool" routerLink="/settings" [title]="actions.hint('OPEN_SETTINGS')">
          <app-icon [icon]="gear" [size]="18" />
          <span>{{ t().lan.settings }}</span>
        </a>
      </div>
      <div class="title">
        <span>
          {{ title() }}
          @if (lan.live()) {
            <span class="live">{{ t().lan.live }}</span>
          }
        </span>
        @if (scanning()) {
          <div
            class="progress"
            role="progressbar"
            [attr.aria-label]="t().lan.progress"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-valuenow]="percent()"
          >
            <div [style.width.%]="percent()"></div>
          </div>
        }
      </div>
      <div class="group right">
        <label class="search">
          <app-icon [icon]="searchIcon" [size]="14" />
          <input
            #searchInput
            type="search"
            spellcheck="false"
            [placeholder]="t().lan.search"
            [attr.aria-label]="t().lan.searchDevices"
            [value]="query()"
            (input)="query.set($any($event.target).value)"
            (keydown.escape)="query.set('')"
          />
        </label>
        <button
          type="button"
          class="tool"
          [title]="actions.hint('COLOR_SCHEME')"
          (click)="actions.run('COLOR_SCHEME')"
        >
          <app-icon [icon]="palette" [size]="18" />
          <span>{{ t().lan.colorScheme }}</span>
        </button>
        <button
          type="button"
          class="tool"
          [title]="actions.hint('TOGGLE_DETAILS')"
          [attr.aria-pressed]="detailsOpen()"
          (click)="toggleDetails()"
        >
          <app-icon [icon]="panel" [size]="18" />
          <span>{{ t().lan.details }}</span>
        </button>
      </div>
    </header>

    @if (notices().length > 0) {
      <div class="notices">
        @for (notice of notices(); track notice.text) {
          <p [class]="notice.kind" [attr.role]="notice.kind === 'error' ? 'alert' : 'status'">
            {{ notice.text }}
          </p>
        }
      </div>
    }

    <div class="work">
      <app-device-table
        [rows]="shown()"
        [columns]="columns()"
        [(selectedKey)]="selectedKey"
        [(selectedKeys)]="selectedKeys"
        (activated)="editName()"
        (menu)="rowMenu.set($event)"
      />
      @if (rowMenu(); as at) {
        <app-context-menu
          [items]="rowMenuItems()"
          [x]="at.x"
          [y]="at.y"
          [label]="t().lan.rowMenu"
          (choose)="onRowMenu($event)"
          (closed)="rowMenu.set(null)"
        />
      }
      @if (detailsOpen()) {
        <app-splitter
          orientation="vertical"
          pane="after"
          controls="device-detail"
          [label]="t().lan.detailsWidth"
          [size]="detailsWidth()"
          [min]="detailsMin"
          [max]="detailsMax"
          (sizeChange)="liveWidth.set($event)"
          (sizeCommit)="commitWidth($event)"
        />
        <app-device-detail
          id="device-detail"
          [style.width.px]="detailsWidth()"
          [row]="selectedRow()"
          [label]="selectedLabel()"
          [network]="lan.state().network"
          [portScan]="lan.portScan()"
          [portScanError]="lan.portScanError()"
          [portScanLabel]="portScanLabel()"
          (editName)="editName()"
          (startPortScan)="startPortScan()"
          (stopPortScan)="lan.stopPortScan()"
          (setupPortScan)="openPortSetup()"
        />
      }
    </div>

    <footer class="statusbar">
      <span role="status">{{ statusNote() ?? phase() }}</span>
      <span class="grow"></span>
      <span>{{ count() }}</span>
    </footer>

    @if (setupOpen()) {
      @defer {
        <app-scan-setup-dialog (closed)="setupOpen.set(false)" />
      }
    }

    @if (portSetupOpen()) {
      @defer {
        <app-port-scan-dialog
          [initial]="settings.settings().portScan"
          [subject]="selectedRow() ? subject(selectedRow()!) : ''"
          [canScan]="!!selectedRow()?.ipv4 && canScan()"
          (closed)="closePortSetup($event)"
        />
      }
    }

    @if (editing(); as row) {
      @defer {
        <app-label-dialog
          [subject]="subject(row)"
          [networkName]="row.device.hostname ?? ''"
          [initial]="settings.settings().deviceLabels[row.key] ?? null"
          (closed)="saveLabel(row, $event)"
        />
      }
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100vh;
      min-width: 0;
    }
    .toolbar {
      flex: none;
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      gap: 12px;
      padding: 6px 10px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border);
    }
    .group {
      display: flex;
      align-items: center;
      gap: 2px;
    }
    .group.right {
      justify-content: flex-end;
      gap: 8px;
    }
    .tool {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      min-width: 64px;
      padding: 4px 8px;
      font-size: 11px;
      color: var(--text);
      text-decoration: none;
      border-radius: var(--radius);
    }
    a.tool:hover {
      background: var(--bg-hover);
    }
    .tool.start app-icon {
      color: var(--accent);
    }
    .split {
      position: relative;
      display: inline-flex;
      align-items: center;
      margin-right: 6px;
    }
    .chevron {
      align-self: center;
      padding: 4px 3px;
      margin-bottom: 14px;
    }
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 20;
    }
    .menu {
      position: absolute;
      top: calc(100% + 4px);
      left: 0;
      z-index: 21;
      display: grid;
      min-width: 210px;
      padding: 4px;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 8px 28px rgb(0 0 0 / 30%);
    }
    .menu button {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      text-align: left;
      font-size: 13px;
    }
    .menu .mark.off {
      visibility: hidden;
    }
    .live {
      margin-left: 6px;
      padding: 0 6px;
      font-size: 11px;
      color: var(--accent-text);
      background: var(--accent);
      border-radius: 8px;
    }
    .title {
      display: grid;
      justify-items: center;
      gap: 4px;
      min-width: 280px;
      font-size: 13px;
    }
    .progress {
      width: 220px;
      height: 3px;
      background: var(--bg-hover);
      border-radius: 2px;
      overflow: hidden;
    }
    .progress div {
      height: 100%;
      background: var(--accent);
      transition: width 120ms linear;
    }
    .search {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 0 8px;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      color: var(--text-dim);
    }
    .search input {
      width: 200px;
      border: 0;
      padding: 4px 0;
      background: transparent;
      color: var(--text);
    }
    .search input:focus {
      outline: none;
    }
    .search:focus-within {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
    .notices {
      flex: none;
      display: grid;
      gap: 1px;
      border-bottom: 1px solid var(--border);
    }
    .notices p {
      margin: 0;
      padding: 6px 12px;
      background: var(--bg-raised);
      border-left: 3px solid var(--warn);
    }
    .notices p.error {
      border-left-color: var(--danger);
    }
    .work {
      flex: 1;
      min-height: 0;
      display: flex;
    }
    app-device-table {
      flex: 1;
    }
    app-device-detail {
      flex: none;
    }
    .statusbar {
      flex: none;
      display: flex;
      align-items: center;
      gap: 12px;
      height: 26px;
      padding: 0 12px;
      font-size: 12px;
      color: var(--text-dim);
      background: var(--bg-panel);
      border-top: 1px solid var(--border);
    }
    .grow {
      flex: 1;
    }
  `,
})
export class LanPage {
  protected readonly lan = inject(LanStore);
  protected readonly settings = inject(SettingsService);
  protected readonly t = inject(I18n).t;
  protected readonly actions = inject(ActionService);
  private readonly system = inject(SystemStore);
  private readonly api = inject(BackendApi);

  protected readonly play = Play;
  protected readonly square = Square;
  protected readonly pencil = Pencil;
  protected readonly eraser = Eraser;
  protected readonly gear = Settings;
  protected readonly searchIcon = Search;
  protected readonly panel = PanelRight;
  protected readonly palette = Palette;
  protected readonly refresh = RefreshCw;
  protected readonly chevron = ChevronDown;
  protected readonly check = Check;
  protected readonly sliders = SlidersHorizontal;
  protected readonly detailsMin = DETAILS_MIN;
  protected readonly detailsMax = DETAILS_MAX;

  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');

  protected readonly query = signal('');
  protected readonly selectedKey = signal<string | null>(null);
  /** Every selected device (by key), in the order shown. */
  protected readonly selectedKeys = signal<readonly string[]>([]);
  /** Where the context menu of the list is open, or `null`. */
  protected readonly rowMenu = signal<MenuPoint | null>(null);
  /** A short message in the status line instead of the phase (`3 Zeilen kopiert`). */
  protected readonly statusNote = signal<string | null>(null);
  private noteTimer: ReturnType<typeof setTimeout> | undefined;
  protected readonly editing = signal<DeviceRow | null>(null);
  protected readonly modeMenu = signal(false);
  protected readonly setupOpen = signal(false);
  protected readonly portSetupOpen = signal(false);
  protected readonly portScanLabel = computed(() =>
    portScanSummary(
      this.settings.settings().portScan,
      this.t(),
      this.settings.settings().learnedPorts.length,
    ),
  );
  /** The mode chosen for the next start. */
  protected readonly live = computed(() => this.settings.settings().scanMode === 'live');
  protected readonly scanning = computed(() => isRunning(this.lan.state().phase));
  /** The width while the splitter is dragged; stored at the end of the drag. */
  protected readonly liveWidth = signal<number | null>(null);

  protected readonly columns = computed(
    () => {
      const s = this.settings.settings();
      const hidden = new Set<string>(s.hiddenColumns);
      const all = deviceColumns(this.t()).filter((c) => !hidden.has(c.property));
      if (!s.hideEmptyColumns) return all;
      const empty = emptyColumns(
        this.rows(),
        all.map((c) => c.property),
      );
      const shown = all.filter((c) => !empty.has(c.property));
      return shown.length > 0 ? shown : all;
    },
    // the table builds its model per column set: an equal set keeps it
    {
      equal: (a, b) =>
        a.length === b.length &&
        a.every((c, i) => c.property === b[i].property && c.label === b[i].label),
    },
  );
  private readonly rows = computed(() =>
    toRows(this.lan.state().devices, this.settings.settings().deviceLabels, this.t()),
  );
  protected readonly shown = computed(() => searchRows(this.rows(), this.columns(), this.query()));
  protected readonly selectedRow = computed(
    () => this.rows().find((r) => r.key === this.selectedKey()) ?? null,
  );
  /** The selected rows the list shows; the device of the details when nothing else is. */
  private readonly copyRows = computed(() => {
    const rows = selectedRows(this.shown(), this.selectedKeys());
    if (rows.length > 0) return rows;
    const key = this.selectedKey();
    return this.shown().filter((r) => r.key === key);
  });
  protected readonly rowMenuItems = computed((): ContextMenuItem<CopyAction>[] => {
    const rows = this.copyRows();
    const addresses = rows.filter((r) => rowAddress(r) !== '').length;
    return [
      {
        id: 'COPY_ROWS',
        label: this.t().lan.copyRows(rows.length),
        shortcut: this.actions.shortcut('COPY_ROWS'),
        disabled: rows.length === 0,
      },
      {
        id: 'COPY_IPS',
        label: this.t().lan.copyAddresses(addresses),
        shortcut: this.actions.shortcut('COPY_IPS'),
        disabled: addresses === 0,
      },
    ];
  });
  protected readonly selectedLabel = computed(() => {
    const key = this.selectedKey();
    return key ? (this.settings.settings().deviceLabels[key] ?? null) : null;
  });

  protected readonly detailsOpen = computed(() => this.settings.settings().detailsOpen);
  protected readonly detailsWidth = computed(
    () => this.liveWidth() ?? this.settings.settings().detailsWidth,
  );
  protected readonly title = computed(() => scanTitle(this.lan.state(), this.t()));
  protected readonly percent = computed(() => Math.round(this.lan.state().progress * 100));
  protected readonly phase = computed(() =>
    this.lan.live() && !this.scanning()
      ? this.t().lan.phase.liveNext
      : phaseText(this.lan.state(), this.t()),
  );
  protected readonly count = computed(() =>
    countText(this.shown().length, this.lan.state().devices.length, this.t()),
  );
  protected readonly canScan = computed(
    () => this.api.available && (this.system.info()?.scanSupported ?? true),
  );

  /** Errors, platform limits and the hints of the last scan. */
  protected readonly notices = computed(() => {
    const out: { kind: 'error' | 'hint'; text: string }[] = [];
    const error = this.lan.error();
    if (error) out.push({ kind: 'error', text: error });
    if (!this.api.available) {
      out.push({
        kind: 'hint',
        text: this.t().lan.noBackend,
      });
    } else if (this.system.info()?.scanSupported === false) {
      out.push({ kind: 'hint', text: this.t().lan.macOnly });
    }
    for (const hint of this.lan.state().hints) out.push({ kind: 'hint', text: hint });
    return out;
  });

  constructor() {
    const off = this.actions.register({
      EDIT_NAME: () => this.editName(),
      TOGGLE_DETAILS: () => this.toggleDetails(),
      OPEN_SEARCH: () => {
        const input = this.searchInput()?.nativeElement;
        input?.focus();
        input?.select();
      },
      EXPORT_CSV: () => void this.exportCsv(),
      SCAN_SETUP: () => this.openSetup(),
      PORT_SCAN_START: () => this.startPortScan(),
      PORT_SCAN_SETUP: () => this.openPortSetup(),
      COPY_ROWS: () => void this.copy('COPY_ROWS'),
      COPY_IPS: () => void this.copy('COPY_IPS'),
    });
    inject(DestroyRef).onDestroy(() => {
      off();
      clearTimeout(this.noteTimer);
    });

    // the first device (the router, usually) is chosen when nothing is
    effect(() => {
      const rows = this.rows();
      untracked(() => {
        if (this.selectedKey() === null && rows.length > 0) this.selectedKey.set(rows[0].key);
      });
    });
  }

  protected setMode(mode: ScanMode): void {
    this.modeMenu.set(false);
    this.settings.update({ scanMode: mode });
  }

  protected openSetup(): void {
    if (!this.canScan()) return;
    // the interfaces of now: a cable may have been plugged in
    void this.lan.loadInterfaces().then(() => this.setupOpen.set(true));
  }

  /** Port scan of the chosen device with what the settings say. */
  protected startPortScan(): void {
    const ip = this.selectedRow()?.ipv4;
    if (ip && this.canScan()) void this.lan.startPortScan(ip);
  }

  protected openPortSetup(): void {
    this.portSetupOpen.set(true);
  }

  protected closePortSetup(result: PortScanResult | null): void {
    this.portSetupOpen.set(false);
    if (!result) return;
    this.settings.update({ portScan: result.settings });
    if (result.scan) this.startPortScan();
  }

  protected toggleDetails(): void {
    this.settings.update({ detailsOpen: !this.settings.settings().detailsOpen });
  }

  protected commitWidth(width: number): void {
    this.liveWidth.set(null);
    this.settings.update({ detailsWidth: width });
  }

  protected editName(): void {
    const row = this.selectedRow();
    if (row) this.editing.set(row);
  }

  protected subject(row: DeviceRow): string {
    return [row.ipv4, row.mac].filter(Boolean).join(' · ');
  }

  protected saveLabel(row: DeviceRow, result: LabelResult | null): void {
    this.editing.set(null);
    if (!result) return;
    const labels = { ...this.settings.settings().deviceLabels };
    if (result.label) labels[row.key] = result.label;
    else delete labels[row.key];
    this.settings.update({ deviceLabels: labels });
  }

  protected onRowMenu(action: CopyAction): void {
    this.rowMenu.set(null);
    void this.copy(action);
  }

  /** The selected rows (tab-separated) or their addresses into the clipboard. */
  private async copy(action: CopyAction): Promise<void> {
    const rows = this.copyRows();
    const m = this.t().lan;
    const text = action === 'COPY_ROWS' ? rowsText(rows, this.columns()) : addressesText(rows);
    if (!text) return;
    try {
      await copyText(this.api, text);
      this.note(
        action === 'COPY_ROWS'
          ? m.copiedRows(rows.length)
          : m.copiedAddresses(text.split('\n').length),
      );
    } catch (e) {
      console.warn('copy failed', e);
      this.note(m.copyFailed);
    }
  }

  private note(text: string): void {
    clearTimeout(this.noteTimer);
    this.statusNote.set(text);
    this.noteTimer = setTimeout(() => this.statusNote.set(null), NOTE_MS);
  }

  private async exportCsv(): Promise<void> {
    const content = devicesCsv(this.shown(), this.columns());
    try {
      await saveText(
        this.api,
        exportFileName(this.t().lan.exportName, 'csv', new Date()),
        content,
        'text/csv',
      );
    } catch (e) {
      console.warn('export failed', e);
    }
  }
}
