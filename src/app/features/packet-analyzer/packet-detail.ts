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
} from '@angular/core';
import { ProtocolNode } from '../../core/models/capture.models';
import { CaptureStore } from './capture.store';
import { combine, fieldFilter } from './display-filter-logic';
import {
  NodePath,
  ancestors,
  asciiChar,
  deepestAt,
  hexByte,
  hexRows,
  nodeAt,
  pathKey,
  rangeOf,
  visibleNodes,
} from './hex-view-logic';

/** Bytes drawn at most (a reassembled frame can be larger; the rest is named). */
const MAX_SHOWN_BYTES = 64 * 1024;

/**
 * One packet: the protocol tree TShark decoded (keyboard: arrows, Enter/Space) and its bytes as
 * hex and ASCII. Choosing a field marks its bytes; clicking a byte chooses its deepest field.
 */
@Component({
  selector: 'app-packet-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.detailLoading()) {
      <p class="dim pad" role="status">Paket wird dekodiert …</p>
    } @else if (store.detailError(); as e) {
      <p class="error pad" role="alert">{{ e }}</p>
    } @else if (store.detail(); as d) {
      <div class="split">
        <section class="tree-pane" aria-label="Protokollbaum">
          <div class="actions" role="toolbar" aria-label="Feld">
            <span class="dim">{{ selectedNode()?.name || 'Feld wählen' }}</span>
            <span class="grow"></span>
            <button
              type="button"
              class="outline"
              [disabled]="!canFilter()"
              (click)="asFilter('==')"
            >
              == filtern
            </button>
            <button
              type="button"
              class="outline"
              [disabled]="!canFilter()"
              (click)="asFilter('!=')"
            >
              != filtern
            </button>
            <button
              type="button"
              class="outline"
              [disabled]="!canFilter()"
              (click)="asFilter('&&')"
            >
              &amp;&amp; anhängen
            </button>
            <button type="button" class="outline" [disabled]="!selectedNode()" (click)="copy()">
              Wert kopieren
            </button>
          </div>
          <ul
            class="tree"
            role="tree"
            aria-label="Protokolle des Pakets"
            tabindex="0"
            (keydown)="onTreeKey($event)"
            (focus)="ensureSelection()"
          >
            @for (item of visible(); track item.key) {
              <li
                role="treeitem"
                tabindex="-1"
                [attr.aria-level]="item.depth + 1"
                [attr.aria-expanded]="item.node.children.length ? open().has(item.key) : null"
                [attr.aria-selected]="item.key === selectedKey()"
                [class.selected]="item.key === selectedKey()"
                [style.padding-left.px]="8 + item.depth * 16"
                (click)="choose(item.path)"
                (dblclick)="toggle(item.key)"
                (keydown.enter)="toggle(item.key)"
              >
                <span class="twisty" aria-hidden="true">{{
                  item.node.children.length ? (open().has(item.key) ? '▾' : '▸') : ''
                }}</span>
                <span>{{ item.node.showname }}</span>
              </li>
            }
          </ul>
        </section>
        <section class="hex-pane" aria-label="Bytes als Hex und ASCII">
          <div
            class="hex mono"
            role="grid"
            aria-label="Hex- und ASCII-Ansicht; Pfeiltasten wählen ein Byte"
            aria-readonly="true"
            tabindex="0"
            (click)="onHexClick($event)"
            (keydown)="onHexKey($event)"
          >
            @for (row of rows(); track row.offset) {
              <div class="line" role="row">
                <span class="off dim" role="rowheader">{{ row.label }}</span>
                <span class="bytes" role="gridcell">
                  @for (b of row.bytes; track $index) {
                    <span
                      class="b"
                      [attr.data-offset]="row.offset + $index"
                      [class.sel]="inRange(row.offset + $index)"
                      [class.cursor]="cursor() === row.offset + $index"
                      >{{ hex(b) }}</span
                    >
                  }
                </span>
                <span class="ascii" role="gridcell">
                  @for (b of row.bytes; track $index) {
                    <span
                      class="c"
                      [attr.data-offset]="row.offset + $index"
                      [class.sel]="inRange(row.offset + $index)"
                      [class.cursor]="cursor() === row.offset + $index"
                      >{{ ascii(b) }}</span
                    >
                  }
                </span>
              </div>
            }
            @if (d.bytes.length > maxShown || d.truncated) {
              <p class="dim">
                … weitere Bytes nicht dargestellt ({{ d.bytes.length }} gelesen{{
                  d.truncated ? ', Frame größer als 1 MiB' : ''
                }})
              </p>
            }
          </div>
        </section>
      </div>
    } @else {
      <p class="dim pad">Ein Paket wählen, um seine Protokolle und Bytes zu sehen.</p>
    }
  `,
  styles: `
    :host {
      display: flex;
      min-height: 0;
      overflow: hidden;
    }
    .pad {
      padding: 10px;
      margin: 0;
    }
    .error {
      color: var(--danger);
    }
    .split {
      flex: 1;
      display: grid;
      grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
      min-height: 0;
    }
    .tree-pane,
    .hex-pane {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--border);
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 6px;
      border-bottom: 1px solid var(--border);
    }
    .grow {
      flex: 1;
    }
    .tree {
      flex: 1;
      overflow: auto;
      margin: 0;
      padding: 2px 0;
      list-style: none;
      outline-offset: -2px;
    }
    .tree li {
      display: flex;
      gap: 4px;
      padding-top: 1px;
      padding-bottom: 1px;
      white-space: nowrap;
      cursor: default;
    }
    .tree li.selected {
      background: var(--row-selected);
    }
    .twisty {
      width: 12px;
      flex: none;
    }
    .hex {
      flex: 1;
      overflow: auto;
      padding: 4px 8px;
      font-size: 12px;
      line-height: 1.5;
    }
    .line {
      display: flex;
      gap: 14px;
      white-space: pre;
    }
    .bytes {
      display: inline-grid;
      grid-template-columns: repeat(16, 2.4ch);
    }
    .ascii {
      display: inline-grid;
      grid-template-columns: repeat(16, 1ch);
    }
    .sel {
      background: var(--accent);
      color: var(--accent-text);
    }
    .cursor {
      outline: 1px solid var(--text);
    }
  `,
})
export class PacketDetail {
  readonly filterRequested = output<string>();

  protected readonly store = inject(CaptureStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly maxShown = MAX_SHOWN_BYTES;
  protected readonly hex = hexByte;
  protected readonly ascii = asciiChar;
  protected readonly open = signal<ReadonlySet<string>>(new Set());
  protected readonly selected = signal<NodePath | null>(null);
  /** The byte the keyboard is on in the hex view. */
  protected readonly cursor = signal<number | null>(null);

  private readonly layers = computed(() => this.store.detail()?.layers ?? []);
  protected readonly selectedKey = computed(() => {
    const p = this.selected();
    return p ? pathKey(p) : null;
  });
  protected readonly selectedNode = computed(() => {
    const p = this.selected();
    return p ? nodeAt(this.layers(), p) : null;
  });
  private readonly range = computed(() => rangeOf(this.selectedNode()));
  protected readonly canFilter = computed(() => !!this.selectedNode()?.name);
  protected readonly rows = computed(() =>
    hexRows((this.store.detail()?.bytes ?? []).slice(0, MAX_SHOWN_BYTES)),
  );
  protected readonly visible = computed(() =>
    visibleNodes(this.layers(), this.open()).map((v) => ({
      ...v,
      key: pathKey(v.path),
      node: nodeAt(this.layers(), v.path) as ProtocolNode,
    })),
  );

  constructor() {
    // a new packet: the layers open, nothing chosen
    effect(() => {
      const layers = this.layers();
      untracked(() => {
        this.open.set(new Set(layers.map((_, i) => String(i)).slice(1)));
        this.selected.set(null);
      });
    });
  }

  protected inRange(offset: number): boolean {
    const r = this.range();
    return !!r && offset >= r[0] && offset < r[1];
  }

  protected choose(path: NodePath): void {
    this.selected.set(path);
    // the marked bytes come into view
    setTimeout(() => this.host.querySelector('.hex .sel')?.scrollIntoView({ block: 'nearest' }));
  }

  protected toggle(key: string): void {
    const next = new Set(this.open());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.open.set(next);
  }

  protected pickByte(offset: number): void {
    const path = deepestAt(this.layers(), offset);
    if (!path) return;
    const next = new Set(this.open());
    ancestors(path.slice(0, -1)).forEach((k) => next.add(k));
    this.open.set(next);
    this.selected.set(path);
    setTimeout(() =>
      this.host.querySelector('.tree li.selected')?.scrollIntoView({ block: 'nearest' }),
    );
  }

  protected onHexClick(event: MouseEvent): void {
    const offset = Number((event.target as HTMLElement).dataset['offset']);
    if (Number.isInteger(offset)) {
      this.cursor.set(offset);
      this.pickByte(offset);
    }
  }

  protected onHexKey(event: KeyboardEvent): void {
    const count = Math.min(this.store.detail()?.bytes.length ?? 0, MAX_SHOWN_BYTES);
    if (count === 0) return;
    const at = this.cursor() ?? 0;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 16, ArrowUp: -16 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      const next = Math.min(count - 1, Math.max(0, at + step));
      this.cursor.set(next);
      this.pickByte(next);
    }
  }

  protected ensureSelection(): void {
    if (!this.selected() && this.visible().length) this.selected.set(this.visible()[0].path);
  }

  protected onTreeKey(event: KeyboardEvent): void {
    const list = this.visible();
    const at = list.findIndex((v) => v.key === this.selectedKey());
    const current = list[at];
    switch (event.key) {
      case 'ArrowDown':
        if (at < list.length - 1) this.choose(list[at + 1].path);
        break;
      case 'ArrowUp':
        if (at > 0) this.choose(list[at - 1].path);
        break;
      case 'ArrowRight':
        if (current?.node.children.length) {
          if (!this.open().has(current.key)) this.toggle(current.key);
          else this.choose([...current.path, 0]);
        }
        break;
      case 'ArrowLeft':
        if (current && this.open().has(current.key)) this.toggle(current.key);
        else if (current && current.path.length > 1) this.choose(current.path.slice(0, -1));
        break;
      case ' ':
      case 'Enter':
        if (current) this.toggle(current.key);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  protected asFilter(op: '==' | '!=' | '&&'): void {
    const node = this.selectedNode();
    if (!node?.name) return;
    const value = node.value && node.size > 0 ? node.value : null;
    if (op === '&&')
      this.filterRequested.emit(
        combine(this.store.displayFilter(), fieldFilter(node.name, value), '&&'),
      );
    else this.filterRequested.emit(fieldFilter(node.name, value, op));
  }

  protected copy(): void {
    const node = this.selectedNode();
    if (node)
      void navigator.clipboard?.writeText(node.value ?? node.showname).catch(() => undefined);
  }
}
