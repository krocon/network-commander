import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { TableSignalComponent } from '@guiexpert/angular-table';
import {
  AreaIdent,
  AreaModelIf,
  AreaModelObjectArray,
  CellRange,
  CellRendererIf,
  ColumnDef,
  DefaultRowHeights,
  FocusModel,
  GeCellActivateEvent,
  GeMouseEvent,
  SelectionModel,
  Size,
  TableApi,
  TableCellUpdateEvent,
  TableFactory,
  TableOptions,
  TableOptionsIf,
  TrueFn,
} from '@guiexpert/table';
import { I18n } from '../../core/i18n/i18n.service';
import { Messages } from '../../core/i18n/messages.de';
import {
  COLUMN_PROPERTIES,
  DeviceColumn,
  DeviceRow,
  compareIp,
  comparePing,
  pingText,
  timeText,
} from './lan-logic';

const HEADER_HEIGHT = 30;
/** A changed cell flashes once (`styles.scss`). */
const FLASH = { 'cell-updated': true };
const ROW_HEIGHT = 28;

/** The ping cell: a dot (green: answered, red: silent) and the round trip. Text only, no HTML. */
class PingRenderer implements CellRendererIf {
  constructor(private readonly m: Messages) {}

  render(
    cellDiv: HTMLDivElement,
    _rowIndex: number,
    _columnIndex: number,
    _areaIdent: AreaIdent,
    _areaModel: AreaModelIf,
    cellValue: unknown,
  ): undefined {
    const ms = typeof cellValue === 'number' ? cellValue : null;
    const dot = document.createElement('span');
    dot.className = ms === null ? 'ping-dot silent' : 'ping-dot answered';
    const text = document.createElement('span');
    text.className = 'ping-ms';
    text.textContent = pingText(ms);
    cellDiv.replaceChildren(dot, text);
    cellDiv.title = ms === null ? this.m.lan.noPing : this.m.lan.pingIn(pingText(ms));
    return undefined;
  }
}

/** Where the context menu of the list opens, in window coordinates. */
export interface MenuPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * The device list on the GuiExpert Table. While a scan runs the rows change many times a second:
 * the model is built once per column set and gets the new rows with `setRows`, so sort order,
 * scroll position and the selected devices (by key) stay. Several rows can be selected (⇧, ⌘);
 * `selectedKey` is the one the details show.
 */
@Component({
  selector: 'app-device-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TableSignalComponent],
  template: `
    <guiexpert-table-signal
      [tableModel]="model()"
      [tableOptions]="options"
      [(tableApi)]="api"
      (selectionChanged)="readSelection()"
      (cellActivated)="onActivated($event)"
      (contextMenu)="onContextMenu($event)"
    />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      min-width: 0;
    }
    guiexpert-table-signal {
      flex: 1;
      min-height: 0;
    }
  `,
})
export class DeviceTable {
  readonly rows = input.required<readonly DeviceRow[]>();
  readonly columns = input.required<readonly DeviceColumn[]>();
  /** The key of the device the details show. */
  readonly selectedKey = model<string | null>(null);
  /** The keys of all selected devices, in the order shown; `selectedKey` among them. */
  readonly selectedKeys = model<readonly string[]>([]);
  /** Double click or Enter on a row. */
  readonly activated = output<DeviceRow>();
  /** Right click (or the context menu key) on a row; the row is selected then. */
  readonly menu = output<MenuPoint>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly i18n = inject(I18n);
  protected readonly api = signal<TableApi | undefined>(undefined);
  /** When each device (by key) appeared or changed last, as shown in the column `changed`. */
  private readonly changedAt = new Map<string, string>();
  /** The rows last shown, by key: what a new row is compared with. */
  private readonly previous = new Map<string, DeviceRow>();
  private readonly selectionModel = new SelectionModel('row', 'multi');
  private readonly focusModel = new FocusModel('cell');
  protected readonly options: TableOptionsIf = {
    ...new TableOptions(),
    hoverColumnVisible: false,
    defaultRowHeights: new DefaultRowHeights(HEADER_HEIGHT, ROW_HEIGHT, 0),
    getSelectionModel: () => this.selectionModel,
    getFocusModel: () => this.focusModel,
  };

  protected readonly model = computed(() =>
    TableFactory.createTableModel({
      defaultRowHeights: this.options.defaultRowHeights,
      rows: untracked(() => this.stamped(this.rows())),
      columnDefs: this.columns().map((column) =>
        ColumnDef.create({
          property: column.property,
          headerLabel: column.label,
          width: column.width ? new Size(column.width, 'px') : new Size(1, 'weight'),
          sortable: TrueFn,
          sortComparator:
            column.property === 'ipv4'
              ? (a: string, b: string) => compareIp(a, b)
              : column.property === 'ping'
                ? (a: number | null, b: number | null) => comparePing(a, b)
                : undefined,
          bodyRenderer: column.property === 'ping' ? new PingRenderer(this.i18n.t()) : undefined,
        }),
      ),
    }),
  );

  constructor() {
    // new rows into the existing model; the sort order and the selected device stay
    effect(() => {
      const rows = this.rows();
      const api = this.api();
      untracked(() => {
        if (!api) return;
        // the column set changed in the same tick: the new model (built from these rows) is
        // on its way, the one in the table has other columns
        if (!this.modelFits(api)) return;
        if (this.updateInPlace(api, rows)) return;
        const body = api.getBodyModel() as AreaModelObjectArray<DeviceRow>;
        const resized = body.getRowCount() !== rows.length;
        body.setRows(this.stamped(rows));
        api.reSort();
        this.restoreSelection(api);
        // another row count needs new heights and scroll size; the position stays
        if (resized) api.repaintHard();
        else api.repaint();
      });
    });
    // a device chosen elsewhere (or none) shows here
    effect(() => {
      this.selectedKey();
      const api = this.api();
      untracked(() => {
        if (api) {
          this.restoreSelection(api);
          api.repaint();
        }
      });
    });
  }

  /** The model in the table has the columns of `columns()`, in that order. */
  private modelFits(api: TableApi): boolean {
    const defs = api.getTableModel().getColumnDefs() ?? [];
    const columns = this.columns();
    return (
      defs.length === columns.length && defs.every((d, i) => d.property === columns[i].property)
    );
  }

  /**
   * The same devices as shown (a live scan, names arriving): only the cells that changed are
   * written (`updateCells`) and flash once; rows, order, scroll position and selection stay.
   * `false` when devices came or went: then the rows are set anew.
   */
  private updateInPlace(api: TableApi, rows: readonly DeviceRow[]): boolean {
    const body = api.getBodyModel();
    const count = body.getRowCount();
    if (count !== rows.length || count === 0) return false;
    const byKey = new Map(rows.map((r) => [r.key, r]));
    if (byKey.size !== rows.length) return false;
    const shown: DeviceRow[] = [];
    for (let i = 0; i < count; i++) {
      const row = body.getRowByIndex(i) as DeviceRow | undefined;
      if (!row || !byKey.has(row.key)) return false;
      shown.push(row);
    }
    const columns = this.columns();
    const events: TableCellUpdateEvent[] = [];
    let repaint = false;
    const changedColumn = columns.findIndex((c) => c.property === 'changed');
    const now = timeText(Date.now(), this.i18n.t().locale);
    shown.forEach((row, index) => {
      const next = byKey.get(row.key) as DeviceRow;
      let changed = false;
      columns.forEach((column, columnIndex) => {
        if (column.property === 'changed') return;
        const value = next[column.property];
        if (value === row[column.property]) return;
        changed = true;
        // the ping cell has its own renderer: it is drawn again with the others
        if (column.property === 'ping') repaint = true;
        else events.push(new TableCellUpdateEvent('body', index, columnIndex, value, FLASH));
      });
      this.previous.set(row.key, next);
      if (changed) {
        this.changedAt.set(row.key, now);
        // value cell and timestamp cell together
        if (changedColumn >= 0) {
          events.push(new TableCellUpdateEvent('body', index, changedColumn, now));
        }
      }
      // the table keeps the object: it gets the new values (and the device behind them)
      Object.assign(row, next, { changed: this.changedAt.get(row.key) ?? '' });
    });
    if (events.length > 0) api.updateCells(events);
    if (repaint) api.repaint();
    return true;
  }

  /** The rows with the time each device appeared or changed last; new devices get now. */
  private stamped(rows: readonly DeviceRow[]): DeviceRow[] {
    // an emptied list starts over: what comes next is new
    if (rows.length === 0) {
      this.changedAt.clear();
      this.previous.clear();
    }
    const now = timeText(Date.now(), this.i18n.t().locale);
    return rows.map((row) => {
      const before = this.previous.get(row.key);
      if (!before || this.differs(before, row)) this.changedAt.set(row.key, now);
      this.previous.set(row.key, row);
      return { ...row, changed: this.changedAt.get(row.key) ?? now };
    });
  }

  /** A shown value of the device is another one (all columns, also hidden ones). */
  private differs(a: DeviceRow, b: DeviceRow): boolean {
    return COLUMN_PROPERTIES.some((p) => p !== 'changed' && a[p] !== b[p]);
  }

  /**
   * Selects the rows of `selectedKeys` (or only `selectedKey` when that is not among them) in the
   * rows of the table now; `selectedKeys` then holds the ones shown.
   */
  private restoreSelection(api: TableApi): void {
    const key = this.selectedKey();
    let keys = new Set(this.selectedKeys());
    if (key === null) keys = new Set();
    else if (!keys.has(key)) keys = new Set([key]);
    const body = api.getBodyModel();
    const count = body.getRowCount();
    const indices: number[] = [];
    const shown: string[] = [];
    let primary = -1;
    for (let i = 0; i < count; i++) {
      const rowKey = (body.getRowByIndex(i) as DeviceRow | undefined)?.key;
      if (rowKey === undefined || !keys.has(rowKey)) continue;
      indices.push(i);
      shown.push(rowKey);
      if (rowKey === key) primary = i;
    }
    if (!sameList(shown, this.selectedKeys())) this.selectedKeys.set(shown);
    const current = this.selectionModel.getMergedRowIndices(count);
    if (sameList(current, indices)) return;
    this.selectionModel.clear();
    for (const index of indices) this.selectionModel.addSelection(CellRange.singleRow(index));
    if (primary >= 0) {
      // the keyboard goes on from the chosen device, not from where its row was before
      const [, column] = this.focusModel.getFocus();
      this.focusModel.setFocus(primary, Math.max(0, column));
    }
  }

  protected readSelection(): void {
    const api = this.api();
    if (!api) return;
    const body = api.getBodyModel();
    const indices = this.selectionModel.getMergedRowIndices(body.getRowCount());
    const [focusRow] = this.focusModel.getFocus();
    const keys: string[] = [];
    let primary: string | null = null;
    for (const index of indices) {
      const row = body.getRowByIndex(index) as DeviceRow | undefined;
      if (!row) continue;
      keys.push(row.key);
      if (index === focusRow) primary = row.key;
    }
    // a scan that replaces rows keeps the device chosen; only the user clears it
    if (keys.length === 0) return;
    if (!sameList(keys, this.selectedKeys())) this.selectedKeys.set(keys);
    // the row of the focus (the one clicked last), else the first
    this.selectedKey.set(primary ?? keys[0]);
  }

  /** A right click on a row not selected selects only that row; then the menu opens. */
  protected onContextMenu(event: GeMouseEvent): void {
    const api = this.api();
    const original = event.originalEvent;
    if (!api || event.areaIdent !== 'body' || event.rowIndex < 0) return;
    const body = api.getBodyModel();
    if (!body.getRowByIndex(event.rowIndex)) return;
    original?.preventDefault();
    const selected = this.selectionModel.getMergedRowIndices(body.getRowCount());
    if (!selected.includes(event.rowIndex)) {
      this.selectionModel.clear();
      this.selectionModel.addSelection(CellRange.singleRow(event.rowIndex));
      this.focusModel.setFocus(event.rowIndex, Math.max(0, event.columnIndex));
      this.readSelection();
      api.repaint();
    }
    // the context menu key has no pointer position: the menu opens at the list
    const box = this.host.nativeElement.getBoundingClientRect();
    const pointer = original && (original.clientX !== 0 || original.clientY !== 0);
    this.menu.emit(
      pointer
        ? { x: original.clientX, y: original.clientY }
        : { x: box.left + 40, y: box.top + 40 },
    );
  }

  protected onActivated(event: GeCellActivateEvent): void {
    if (event.areaIdent !== 'body') return;
    const row = event.row as DeviceRow | undefined;
    if (row) {
      this.selectedKey.set(row.key);
      this.activated.emit(row);
    }
  }
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}
