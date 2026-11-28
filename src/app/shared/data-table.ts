import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TableSignalComponent } from '@guiexpert/angular-table';
import {
  ColumnDef,
  DefaultRowHeights,
  GeMouseEvent,
  SelectionModel,
  Size,
  TableApi,
  TableFactory,
  TableOptions,
  TableOptionsIf,
  TrueFn,
} from '@guiexpert/table';
import { BackendApi } from '../core/api/backend-api';
import {
  exportFileName,
  filterRows,
  toCsv,
  toJson,
  toggleColumn,
  visibleColumns,
} from './data-table-logic';
import { saveText } from './export';

/** Row heights of every `app-data-table`, so a page can size a table to its rows. */
export const TABLE_HEADER_HEIGHT = 30;
export const TABLE_ROW_HEIGHT = 28;
/** Height of the tool line (filter, columns, actions) when `toolbar` is on. */
export const TABLE_TOOLBAR_HEIGHT = 36;

/** The height that shows `rows` rows without scrolling (with the border). */
export function tableHeight(rows: number, toolbar = false): number {
  return TABLE_HEADER_HEIGHT + rows * TABLE_ROW_HEIGHT + 2 + (toolbar ? TABLE_TOOLBAR_HEIGHT : 0);
}

export interface DataColumn<T> {
  readonly property: keyof T & string;
  readonly label: string;
  /** Pixels; without it the column shares the rest of the width. */
  readonly width?: number;
  readonly sortable?: boolean;
  /** Hidden at first; the user can show it in the column chooser. */
  readonly hidden?: boolean;
}

/** An entry of the context menu of a table. */
export interface TableMenuItem {
  readonly id: string;
  readonly label: string;
  /** Only possible with at least one row chosen. */
  readonly needsRows?: boolean;
}

export interface TableMenuAction<T> {
  readonly id: string;
  /** The selected rows, or the row that was right-clicked. */
  readonly rows: readonly T[];
}

interface OpenMenu {
  readonly x: number;
  readonly y: number;
  readonly rows: readonly unknown[];
}

const EXPORTS: readonly TableMenuItem[] = [
  { id: 'export-csv', label: 'Als CSV exportieren' },
  { id: 'export-json', label: 'Als JSON exportieren' },
];

/**
 * A table of row objects on the GuiExpert Table (virtual scrolling, sorting, column resizing, row
 * selection). The element needs a height from its parent. Cell values are shown as text.
 *
 * With `toolbar`: a quick filter, a column chooser and an actions menu. The context menu (right
 * click, `Shift+F10`, the menu key or the actions button) holds the entries of `menuItems` and the
 * export of the selected – without a selection the visible – rows as CSV or JSON.
 *
 * A new `rows` array builds a new table model: fine for lists of hundreds of rows; lists that keep
 * growing to many thousands go through the `TableApi` (`appendRows`) instead.
 */
@Component({
  selector: 'app-data-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TableSignalComponent],
  // keys bubble up from the table inside: Shift+F10 / the menu key open the context menu
  host: { '(keydown)': 'onKey($event)' },
  template: `
    @if (toolbar()) {
      <div class="tools" role="toolbar" [attr.aria-label]="label() + ': Werkzeuge'">
        <input
          type="search"
          placeholder="Filtern …"
          spellcheck="false"
          [attr.aria-label]="label() + ' filtern'"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
        />
        <span class="dim" role="status">
          {{ shown().length }} von {{ rows().length }}
          @if (selected().length > 0) {
            · {{ selected().length }} ausgewählt
          }
        </span>
        <span class="grow"></span>
        <button
          #chooserButton
          type="button"
          class="outline"
          aria-haspopup="true"
          [attr.aria-expanded]="chooserOpen()"
          (click)="chooserOpen.set(!chooserOpen())"
        >
          Spalten
        </button>
        <button
          #menuButton
          type="button"
          class="outline"
          aria-haspopup="menu"
          [attr.aria-expanded]="menu() !== null"
          (click)="openMenuAtElement(menuButton)"
        >
          Aktionen
        </button>
        @if (chooserOpen()) {
          <div
            class="backdrop"
            tabindex="-1"
            (click)="chooserOpen.set(false)"
            (keydown.escape)="chooserOpen.set(false)"
          ></div>
          <div
            class="popover chooser"
            role="group"
            tabindex="-1"
            aria-label="Sichtbare Spalten"
            (keydown.escape)="chooserOpen.set(false); chooserButton.focus()"
          >
            @for (column of columns(); track column.property) {
              <label>
                <input
                  type="checkbox"
                  [checked]="!hidden().has(column.property)"
                  (change)="toggle(column.property)"
                />
                {{ column.label }}
              </label>
            }
          </div>
        }
      </div>
    }
    <div class="grid">
      <guiexpert-table-signal
        [tableModel]="model()"
        [tableOptions]="options"
        [(tableApi)]="api"
        (mouseClicked)="onClick($event)"
        (contextMenu)="onContextMenu($event)"
        (selectionChanged)="readSelection()"
      />
    </div>
    @if (menu(); as open) {
      <div
        class="backdrop"
        tabindex="-1"
        (click)="closeMenu()"
        (keydown.escape)="closeMenu()"
        (contextmenu)="$event.preventDefault(); closeMenu()"
      ></div>
      <div
        #menuElement
        class="popover menu"
        role="menu"
        tabindex="-1"
        [attr.aria-label]="label() + ': Aktionen'"
        [style.left.px]="open.x"
        [style.top.px]="open.y"
        (keydown)="onMenuKey($event)"
      >
        @for (item of entries(); track item.id) {
          <button
            type="button"
            role="menuitem"
            [disabled]="item.needsRows && open.rows.length === 0"
            (click)="pick(item.id)"
          >
            {{ item.label }}
            @if (item.id.startsWith('export-')) {
              <span class="dim">
                ({{
                  open.rows.length > 0
                    ? open.rows.length + ' ausgewählt'
                    : shown().length + ' sichtbar'
                }})
              </span>
            }
          </button>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      position: relative;
    }
    .grid {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }
    guiexpert-table-signal {
      flex: 1;
      min-height: 0;
    }
    .tools {
      height: 36px;
      flex: none;
      display: flex;
      align-items: center;
      gap: 8px;
      position: relative;
    }
    .tools input[type='search'] {
      width: 220px;
    }
    .grow {
      flex: 1;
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
      top: 34px;
      right: 70px;
      display: grid;
      gap: 2px;
      max-height: 320px;
      overflow: auto;
      min-width: 180px;
    }
    .chooser label {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 2px 6px;
      white-space: nowrap;
    }
    .menu {
      position: fixed;
      display: grid;
      min-width: 220px;
    }
    .menu button {
      text-align: left;
      padding: 4px 10px;
    }
  `,
})
export class DataTable<T extends object> {
  readonly rows = input.required<readonly T[]>();
  readonly columns = input.required<readonly DataColumn<T>[]>();
  /** `multi`: Shift/Ctrl click selects several rows. */
  readonly selection = input<'single' | 'multi'>('single');
  /** Shows the filter, the column chooser and the actions menu. */
  readonly toolbar = input(false);
  /** Name of the table for screen readers and export files. */
  readonly label = input('Tabelle');
  /** Entries of the context menu besides the exports. */
  readonly menuItems = input<readonly TableMenuItem[]>([]);
  /** A click on a body row. */
  readonly rowClicked = output<T>();
  /** The selected rows changed. */
  readonly selectionChanged = output<readonly T[]>();
  /** An entry of `menuItems` was chosen. */
  readonly menuAction = output<TableMenuAction<T>>();

  private readonly backend = inject(BackendApi);
  protected readonly api = signal<TableApi | undefined>(undefined);
  private readonly menuElement = viewChild<ElementRef<HTMLElement>>('menuElement');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected readonly query = signal('');
  protected readonly hidden = signal<ReadonlySet<string>>(new Set());
  protected readonly chooserOpen = signal(false);
  protected readonly menu = signal<OpenMenu | null>(null);
  protected readonly selected = signal<readonly T[]>([]);
  protected readonly entries = computed(() => [...this.menuItems(), ...EXPORTS]);

  private readonly selectionModel = new SelectionModel('row', 'single');
  protected readonly options: TableOptionsIf = {
    ...new TableOptions(),
    hoverColumnVisible: false,
    defaultRowHeights: new DefaultRowHeights(TABLE_HEADER_HEIGHT, TABLE_ROW_HEIGHT, 0),
    getSelectionModel: () => this.selectionModel,
  };

  protected readonly visible = computed(() => visibleColumns(this.columns(), this.hidden()));
  protected readonly shown = computed(() =>
    this.toolbar() ? filterRows(this.rows(), this.visible(), this.query()) : this.rows(),
  );

  protected readonly model = computed(() =>
    TableFactory.createTableModel({
      defaultRowHeights: this.options.defaultRowHeights,
      rows: [...this.shown()],
      columnDefs: this.visible().map((column) =>
        ColumnDef.create({
          property: column.property,
          headerLabel: column.label,
          width: column.width ? new Size(column.width, 'px') : new Size(1, 'weight'),
          sortable: column.sortable === false ? undefined : TrueFn,
        }),
      ),
    }),
  );

  constructor() {
    effect(() => {
      this.selectionModel.selectionMode = this.selection();
    });
    // columns marked hidden start hidden; a new column set starts over
    effect(() => {
      const columns = this.columns();
      untracked(() =>
        this.hidden.set(new Set(columns.filter((c) => c.hidden).map((c) => c.property))),
      );
    });
    // a new model has no selection
    effect(() => {
      this.model();
      untracked(() => {
        if (this.selected().length > 0) {
          this.selected.set([]);
          this.selectionChanged.emit([]);
        }
      });
    });
  }

  protected toggle(property: string): void {
    this.hidden.set(toggleColumn(this.columns(), this.hidden(), property));
  }

  private rowAt(index: number): T | undefined {
    return this.api()?.getBodyModel().getRowByIndex(index) as T | undefined;
  }

  protected onClick(event: GeMouseEvent): void {
    if (event.areaIdent !== 'body' || event.rowIndex < 0) return;
    const row = this.rowAt(event.rowIndex);
    if (row) this.rowClicked.emit(row);
  }

  protected readSelection(): void {
    const api = this.api();
    if (!api) return;
    const body = api.getBodyModel();
    const indices = this.selectionModel.getMergedRowIndices(body.getRowCount());
    const rows = indices.map((i) => body.getRowByIndex(i) as T).filter(Boolean);
    this.selected.set(rows);
    this.selectionChanged.emit(rows);
  }

  protected onContextMenu(event: GeMouseEvent): void {
    const mouse = event.originalEvent;
    mouse?.preventDefault();
    let rows: readonly T[] = this.selected();
    if (event.areaIdent === 'body' && event.rowIndex >= 0) {
      const row = this.rowAt(event.rowIndex);
      if (row && !rows.includes(row)) rows = [row];
    }
    this.openMenu(mouse?.clientX ?? 0, mouse?.clientY ?? 0, rows);
  }

  protected openMenuAtElement(element: HTMLElement): void {
    const box = element.getBoundingClientRect();
    this.openMenu(box.right - 220, box.bottom + 2, this.selected());
  }

  private openMenu(x: number, y: number, rows: readonly T[]): void {
    const maxX = Math.max(0, window.innerWidth - 240);
    const maxY = Math.max(0, window.innerHeight - 40 * this.entries().length);
    this.menu.set({ x: Math.min(Math.max(0, x), maxX), y: Math.min(y, maxY), rows });
    setTimeout(() =>
      this.menuElement()?.nativeElement.querySelector<HTMLButtonElement>('button:enabled')?.focus(),
    );
  }

  protected closeMenu(): void {
    this.menu.set(null);
    this.host.querySelector<HTMLElement>('.grid [tabindex], .grid')?.focus();
  }

  /** `Shift+F10` and the context menu key open the menu at the table. */
  protected onKey(event: KeyboardEvent): void {
    if (this.menu() || !(event.target as HTMLElement).closest('.grid')) return;
    if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
      event.preventDefault();
      const box = this.host.getBoundingClientRect();
      this.openMenu(box.left + 24, box.top + 40, this.selected());
    }
  }

  protected onMenuKey(event: KeyboardEvent): void {
    const buttons = [
      ...(this.menuElement()?.nativeElement.querySelectorAll<HTMLButtonElement>('button:enabled') ??
        []),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      this.closeMenu();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(at + step + buttons.length) % buttons.length]?.focus();
    }
  }

  protected pick(id: string): void {
    const open = this.menu();
    this.closeMenu();
    if (!open) return;
    const rows = open.rows as readonly T[];
    if (id === 'export-csv' || id === 'export-json') {
      void this.export(id === 'export-csv' ? 'csv' : 'json', rows.length > 0 ? rows : this.shown());
      return;
    }
    this.menuAction.emit({ id, rows });
  }

  private async export(kind: 'csv' | 'json', rows: readonly T[]): Promise<void> {
    const columns = this.visible();
    const content = kind === 'csv' ? toCsv(rows, columns) : toJson(rows, columns);
    const name = exportFileName(this.label(), kind, new Date());
    try {
      await saveText(this.backend, name, content, kind === 'csv' ? 'text/csv' : 'application/json');
    } catch (e) {
      console.warn('export failed', e);
    }
  }
}
