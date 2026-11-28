import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TableSignalComponent } from '@guiexpert/angular-table';
import {
  AreaModel,
  ColumnDef,
  DefaultRowHeights,
  GeMouseEvent,
  SelectionModel,
  Size,
  SortItem,
  TableApi,
  TableFactory,
  TableOptions,
  TableOptionsIf,
  TrueFn,
} from '@guiexpert/table';
import { PacketRow } from '../../core/models/capture.models';
import { SettingsService } from '../../core/settings/settings.service';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { fieldFilter } from './display-filter-logic';
import { CaptureStore } from './capture.store';
import {
  PACKET_COLUMNS,
  PacketColumn,
  cellText,
  defaultHidden,
  protocolClass,
  shownColumns,
} from './packet-table-logic';

const ROW = 24;
const HEADER = 28;

/**
 * The rows of the packet table, read from the window cache of the store. A row that is not there
 * asks for its block; the table repaints when it arrives. Sorting goes to the backend.
 */
class PacketAreaModel extends AreaModel {
  constructor(
    private readonly store: CaptureStore,
    private readonly columns: readonly PacketColumn[],
  ) {
    super();
    this.areaIdent = 'body';
  }

  override getRowCount(): number {
    return this.store.total();
  }

  override getRowHeight(): number {
    return ROW;
  }

  override getConstantRowHeight(): number {
    return ROW;
  }

  private row(rowIndex: number): PacketRow | undefined {
    const row = this.store.window.get(rowIndex);
    if (!row) {
      const block = this.store.window.want(rowIndex);
      if (block !== null) void this.store.fetchBlock(block);
    }
    return row;
  }

  override getValueAt(rowIndex: number, columnIndex: number): string {
    return cellText(this.row(rowIndex), this.columns[columnIndex]?.property ?? 'number');
  }

  override getRowByIndex(rowIndex: number): PacketRow | undefined {
    return this.store.window.get(rowIndex);
  }

  override getCustomClassesAt(rowIndex: number, columnIndex: number): string[] {
    const row = this.store.window.get(rowIndex);
    if (!row) return [];
    const classes: string[] = [];
    const property = this.columns[columnIndex]?.property;
    if (property === 'protocol') {
      const cls = protocolClass(row.protocol);
      if (cls) classes.push(cls);
    }
    if (property === 'number' && row.marked) classes.push('packet-marked');
    return classes;
  }

  override doSort(sortItems: SortItem[]): boolean {
    const item = sortItems[0];
    const column = item ? this.columns[item.columnIndex] : undefined;
    if (!item || !column || !item.sortState) void this.store.setSort('number', 'asc');
    else void this.store.setSort(column.sort, item.sortState);
    return true;
  }
}

interface Menu {
  readonly x: number;
  readonly y: number;
  readonly row: PacketRow;
}

/** The virtual packet table: hundreds of thousands of rows, only the visible ones in memory. */
@Component({
  selector: 'app-packet-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TableSignalComponent, ConfirmDialog],
  host: { '(keydown)': 'onKey($event)' },
  template: `
    <div class="tools">
      <span class="dim" role="status">
        {{ store.total() }}
        {{ store.displayFilter() ? 'gefiltert von ' + store.totalAll() : 'Pakete' }}
        @if (store.indexing()) {
          · wird gelesen …
        }
        @if (store.capped()) {
          · Tabelle zeigt die ersten 2 000 000
        }
      </span>
      <span class="grow"></span>
      @if (store.active()?.running) {
        <label class="check">
          <input
            type="checkbox"
            [checked]="follow()"
            (change)="follow.set($any($event.target).checked)"
          />
          automatisch mitscrollen
        </label>
      }
      <button
        type="button"
        class="outline"
        aria-haspopup="true"
        [attr.aria-expanded]="chooser()"
        (click)="chooser.set(!chooser())"
      >
        Spalten
      </button>
      @if (chooser()) {
        <div
          class="popover chooser"
          role="group"
          aria-label="Sichtbare Spalten"
          tabindex="-1"
          (keydown.escape)="chooser.set(false)"
        >
          @for (c of allColumns; track c.property) {
            <label>
              <input
                type="checkbox"
                [checked]="!hidden().has(c.property)"
                (change)="toggle(c.property)"
              />
              {{ c.label }}
            </label>
          }
        </div>
      }
    </div>
    <div class="grid">
      <guiexpert-table-signal
        [tableModel]="model()"
        [tableOptions]="options"
        [(tableApi)]="api"
        (mouseClicked)="onClick($event)"
        (contextMenu)="onContext($event)"
        (selectionChanged)="onSelection()"
        (scroll)="onScroll()"
      />
    </div>
    @if (menu(); as m) {
      <div
        class="backdrop"
        tabindex="-1"
        (click)="menu.set(null)"
        (keydown.escape)="menu.set(null)"
      ></div>
      <div
        #menuEl
        class="popover menu"
        role="menu"
        tabindex="-1"
        [style.left.px]="m.x"
        [style.top.px]="m.y"
        (keydown)="onMenuKey($event)"
      >
        <button type="button" role="menuitem" (click)="mark(m.row)">
          {{ m.row.marked ? 'Markierung entfernen' : 'Markieren' }}
        </button>
        <button type="button" role="menuitem" (click)="openComment(m.row)">Kommentar …</button>
        <button
          type="button"
          role="menuitem"
          [disabled]="m.row.tcpStream === null"
          (click)="followStream(m.row)"
        >
          Follow TCP Stream
        </button>
        <button type="button" role="menuitem" (click)="filter(m.row, 'source')">
          Als Filter: Quelle {{ m.row.source }}
        </button>
        <button type="button" role="menuitem" (click)="filter(m.row, 'destination')">
          Als Filter: Ziel {{ m.row.destination }}
        </button>
        <button type="button" role="menuitem" (click)="filter(m.row, 'protocol')">
          Als Filter: Protokoll {{ m.row.protocol }}
        </button>
        <button type="button" role="menuitem" (click)="exportOne(m.row, 'pcapng')">
          Paket als PCAPNG speichern
        </button>
        <button type="button" role="menuitem" (click)="exportOne(m.row, 'json')">
          Paket als JSON speichern
        </button>
      </div>
    }
    @if (commenting(); as row) {
      <app-confirm-dialog
        [title]="'Kommentar zu Paket ' + row.number"
        confirmLabel="Speichern"
        (confirmed)="saveComment(row)"
        (cancelled)="commenting.set(null)"
      >
        <label class="field">
          <span>Kommentar (leer = entfernen)</span>
          <textarea
            rows="4"
            maxlength="2000"
            [value]="draft()"
            (input)="draft.set($any($event.target).value)"
          ></textarea>
        </label>
      </app-confirm-dialog>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      position: relative;
    }
    .tools {
      display: flex;
      align-items: center;
      gap: 8px;
      height: 30px;
      position: relative;
    }
    .grow {
      flex: 1;
    }
    .check {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .grid {
      flex: 1;
      min-height: 0;
      display: flex;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }
    guiexpert-table-signal {
      flex: 1;
      min-height: 0;
    }
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 20;
    }
    .popover {
      z-index: 21;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: 0 6px 24px rgb(0 0 0 / 30%);
      padding: 4px;
    }
    .chooser {
      position: absolute;
      top: 30px;
      right: 0;
      display: grid;
      gap: 2px;
      min-width: 180px;
    }
    .chooser label {
      display: flex;
      gap: 6px;
      padding: 2px 6px;
    }
    .menu {
      position: fixed;
      display: grid;
      min-width: 240px;
    }
    .menu button {
      text-align: left;
      padding: 4px 10px;
      max-width: 360px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .field {
      display: grid;
      gap: 4px;
    }
    textarea {
      width: 100%;
      resize: vertical;
    }
  `,
})
export class PacketTable {
  /** "Follow TCP Stream" was chosen. */
  readonly followRequested = output<number>();
  /** A filter to put into the display filter bar. */
  readonly filterRequested = output<string>();

  protected readonly store = inject(CaptureStore);
  private readonly settings = inject(SettingsService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly menuEl = viewChild<ElementRef<HTMLElement>>('menuEl');
  protected readonly api = signal<TableApi | undefined>(undefined);
  protected readonly allColumns = PACKET_COLUMNS;
  protected readonly chooser = signal(false);
  protected readonly menu = signal<Menu | null>(null);
  protected readonly commenting = signal<PacketRow | null>(null);
  protected readonly draft = signal('');
  protected readonly follow = signal(true);

  protected readonly hidden = computed(
    () => new Set(this.settings.settings().packetColumnsHidden ?? [...defaultHidden()]),
  );
  private readonly columns = computed(() => shownColumns(this.hidden()));
  private readonly selection = new SelectionModel('row', 'single');
  protected readonly options: TableOptionsIf = {
    ...new TableOptions(),
    hoverColumnVisible: false,
    defaultRowHeights: new DefaultRowHeights(HEADER, ROW, 0),
    getSelectionModel: () => this.selection,
  };

  protected readonly model = computed(() => {
    const columns = this.columns();
    this.store.viewVersion();
    return untracked(() =>
      TableFactory.createTableModel({
        bodyAreaModel: new PacketAreaModel(this.store, columns),
        defaultRowHeights: this.options.defaultRowHeights,
        columnDefs: columns.map((c) =>
          ColumnDef.create({
            property: c.property,
            headerLabel: c.label,
            width: c.property === 'info' ? new Size(1, 'weight') : new Size(c.width, 'px'),
            sortable: TrueFn,
          }),
        ),
      }),
    );
  });

  constructor() {
    // rows arrived: repaint; while recording, keep the newest row in view
    effect(() => {
      this.store.revision();
      const api = this.api();
      if (!api) return;
      untracked(() => {
        api.repaint();
        const live = this.store.active()?.running;
        const sort = this.store.sort();
        if (
          live &&
          this.follow() &&
          sort.by === 'number' &&
          sort.dir === 'asc' &&
          this.store.total() > 0
        ) {
          api.scrollToIndex(0, this.store.total() - 1);
        }
      });
    });
  }

  /** Brings a frame into view when the view is in frame order and unfiltered. */
  scrollToFrame(frame: number): void {
    const sort = this.store.sort();
    if (this.store.displayFilter() || sort.by !== 'number') return;
    const index = sort.dir === 'asc' ? frame - 1 : this.store.total() - frame;
    if (index >= 0 && index < this.store.total()) this.api()?.scrollToIndex(0, index);
  }

  protected toggle(property: string): void {
    const next = new Set(this.hidden());
    if (next.has(property)) next.delete(property);
    else if (shownColumns(next).length > 1) next.add(property);
    this.settings.update({ packetColumnsHidden: [...next] });
  }

  private rowAt(index: number): PacketRow | undefined {
    return this.store.window.get(index);
  }

  protected onClick(event: GeMouseEvent): void {
    if (event.areaIdent !== 'body' || event.rowIndex < 0) return;
    const row = this.rowAt(event.rowIndex);
    if (row) void this.store.selectPacket(row.number);
  }

  /** Arrow keys move the selection: the detail follows. */
  protected onSelection(): void {
    const index = this.selection.getMergedRowIndices(this.store.total())[0];
    const row = index === undefined ? undefined : this.rowAt(index);
    if (row && row.number !== this.store.selectedFrame()) void this.store.selectPacket(row.number);
  }

  /** The user scrolled away from the end: stop following. */
  protected onScroll(): void {
    const api = this.api();
    if (!api || !this.store.active()?.running) return;
    if (api.getLastVisibleRowIndex() < this.store.total() - 2) this.follow.set(false);
  }

  protected onContext(event: GeMouseEvent): void {
    event.originalEvent?.preventDefault();
    if (event.areaIdent !== 'body' || event.rowIndex < 0) return;
    const row = this.rowAt(event.rowIndex);
    if (row)
      this.openMenu(event.originalEvent?.clientX ?? 0, event.originalEvent?.clientY ?? 0, row);
  }

  private openMenu(x: number, y: number, row: PacketRow): void {
    this.menu.set({
      x: Math.min(x, window.innerWidth - 380),
      y: Math.min(y, window.innerHeight - 280),
      row,
    });
    setTimeout(() =>
      this.menuEl()?.nativeElement.querySelector<HTMLButtonElement>('button')?.focus(),
    );
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.menu() || !((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu'))
      return;
    const frame = this.store.selectedFrame();
    const index = this.selection.getMergedRowIndices(this.store.total())[0];
    const row = index !== undefined ? this.rowAt(index) : undefined;
    if (!row || row.number !== frame) return;
    event.preventDefault();
    const box = this.host.getBoundingClientRect();
    this.openMenu(box.left + 40, box.top + 60, row);
  }

  protected onMenuKey(event: KeyboardEvent): void {
    const buttons = [
      ...(this.menuEl()?.nativeElement.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      this.menu.set(null);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[
        (at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      ]?.focus();
    }
  }

  protected mark(row: PacketRow): void {
    this.menu.set(null);
    void this.store.annotate(row.number, !row.marked, row.comment);
  }

  protected openComment(row: PacketRow): void {
    this.menu.set(null);
    this.draft.set(row.comment ?? '');
    this.commenting.set(row);
  }

  protected saveComment(row: PacketRow): void {
    this.commenting.set(null);
    void this.store.annotate(row.number, row.marked, this.draft().trim() || null);
  }

  protected followStream(row: PacketRow): void {
    this.menu.set(null);
    if (row.tcpStream !== null) this.followRequested.emit(row.tcpStream);
  }

  protected filter(row: PacketRow, what: 'source' | 'destination' | 'protocol'): void {
    this.menu.set(null);
    if (what === 'protocol') this.filterRequested.emit(row.protocol.toLowerCase());
    else {
      const value = row[what];
      const field =
        value.includes(':') && value.split(':').length > 2
          ? 'ipv6.addr'
          : /^[0-9.]+$/.test(value)
            ? 'ip.addr'
            : 'eth.addr';
      this.filterRequested.emit(fieldFilter(field, value));
    }
  }

  protected async exportOne(row: PacketRow, format: 'pcapng' | 'json'): Promise<void> {
    this.menu.set(null);
    await this.store.exportPackets(format, 'selected', [row.number]);
  }
}
