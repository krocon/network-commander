import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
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

/** Row heights of every `app-data-table`, so a page can size a table to its rows. */
export const TABLE_HEADER_HEIGHT = 30;
export const TABLE_ROW_HEIGHT = 28;

/** The height that shows `rows` rows without scrolling (with the border). */
export function tableHeight(rows: number): number {
  return TABLE_HEADER_HEIGHT + rows * TABLE_ROW_HEIGHT + 2;
}

export interface DataColumn<T> {
  readonly property: keyof T & string;
  readonly label: string;
  /** Pixels; without it the column shares the rest of the width. */
  readonly width?: number;
  readonly sortable?: boolean;
}

/**
 * A table of row objects on the GuiExpert Table (virtual scrolling, sorting, column resizing, row
 * selection). The element needs a height from its parent. Cell values are shown as text. A new
 * `rows` array builds a new table model: fine for the short lists of this phase; lists that keep
 * growing will go through the `TableApi` (`appendRows`) instead.
 */
@Component({
  selector: 'app-data-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TableSignalComponent],
  template: `
    <guiexpert-table-signal
      [tableModel]="model()"
      [tableOptions]="options"
      [(tableApi)]="api"
      (mouseClicked)="onClick($event)"
    />
  `,
  styles: `
    :host {
      display: block;
      min-height: 0;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      overflow: hidden;
    }
  `,
})
export class DataTable<T extends object> {
  readonly rows = input.required<readonly T[]>();
  readonly columns = input.required<readonly DataColumn<T>[]>();
  /** A click on a body row. */
  readonly rowClicked = output<T>();

  protected readonly api = signal<TableApi | undefined>(undefined);
  private readonly selection = new SelectionModel('row', 'single');
  protected readonly options: TableOptionsIf = {
    ...new TableOptions(),
    hoverColumnVisible: false,
    defaultRowHeights: new DefaultRowHeights(TABLE_HEADER_HEIGHT, TABLE_ROW_HEIGHT, 0),
    getSelectionModel: () => this.selection,
  };

  protected readonly model = computed(() =>
    TableFactory.createTableModel({
      defaultRowHeights: this.options.defaultRowHeights,
      rows: [...this.rows()],
      columnDefs: this.columns().map((column) =>
        ColumnDef.create({
          property: column.property,
          headerLabel: column.label,
          width: column.width ? new Size(column.width, 'px') : new Size(1, 'weight'),
          sortable: column.sortable === false ? undefined : TrueFn,
        }),
      ),
    }),
  );

  protected onClick(event: GeMouseEvent): void {
    if (event.areaIdent !== 'body' || event.rowIndex < 0) return;
    const row = this.api()?.getBodyModel().getRowByIndex(event.rowIndex) as T | undefined;
    if (row) this.rowClicked.emit(row);
  }
}
