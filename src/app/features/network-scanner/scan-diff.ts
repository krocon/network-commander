import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { formatDateTime } from '../../shared/format';
import { StatusBadge } from '../../shared/status-badge';
import { defaultPair, diffCounts, diffEntries } from './scan-diff-logic';
import { NetworkScannerStore } from './scanner.store';

/**
 * Scan A against scan B: two scans of the history (by default the open one and the one before it
 * with the same targets), what is new, gone, changed or moved, each with symbol and words.
 */
@Component({
  selector: 'app-scan-diff',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StatusBadge],
  template: `
    <div class="pick" role="group" aria-label="Scans wählen">
      <label>
        <span class="dim">Scan A (vorher)</span>
        <select (change)="a.set(+$any($event.target).value)">
          @for (scan of candidates(); track scan.id) {
            <option [value]="scan.id" [selected]="scan.id === a()">{{ label(scan) }}</option>
          }
        </select>
      </label>
      <label>
        <span class="dim">Scan B (nachher)</span>
        <select (change)="b.set(+$any($event.target).value)">
          @for (scan of candidates(); track scan.id) {
            <option [value]="scan.id" [selected]="scan.id === b()">{{ label(scan) }}</option>
          }
        </select>
      </label>
    </div>

    @if (candidates().length < 2) {
      <p class="card dim">Für einen Vergleich braucht es mindestens zwei abgeschlossene Scans.</p>
    } @else if (a() === b()) {
      <p class="card dim">Bitte zwei verschiedene Scans wählen.</p>
    } @else if (store.diffLoading()) {
      <p class="dim" role="status">Vergleiche …</p>
    } @else if (store.diff(); as diff) {
      <p class="counts" role="status">
        <span>+ {{ counts().added }} neu</span>
        <span>− {{ counts().removed }} nicht mehr erreichbar</span>
        <span>~ {{ counts().changed }} geändert</span>
        <span>→ {{ counts().moved }} neue Adresse</span>
        <span class="dim">{{ counts().unchanged }} unverändert</span>
      </p>
      @if (entries().length === 0) {
        <p class="card dim">Keine Unterschiede zwischen den beiden Scans.</p>
      }
      <ul class="entries">
        @for (entry of entries(); track entry.id) {
          <li>
            <details [open]="entry.kind === 'changed' && entry.details.length <= 6">
              <summary>
                <span class="symbol" [class]="entry.kind" aria-hidden="true">{{
                  entry.symbol
                }}</span>
                <app-status-badge [kind]="entry.badge">{{ entry.label }}</app-status-badge>
                <span class="mono">{{ entry.title }}</span>
                @if (entry.details.length > 0) {
                  <span class="dim">({{ entry.details.length }})</span>
                }
              </summary>
              @if (entry.details.length > 0) {
                <ul class="details">
                  @for (d of entry.details; track $index) {
                    <li class="mono">{{ d }}</li>
                  }
                </ul>
              }
            </details>
          </li>
        }
      </ul>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 0;
      overflow: auto;
    }
    .pick {
      display: flex;
      gap: 14px;
      align-items: end;
      flex-wrap: wrap;
    }
    .pick label {
      display: grid;
      gap: 3px;
    }
    .pick select {
      max-width: 380px;
    }
    .counts {
      display: flex;
      gap: 16px;
      margin: 0;
      flex-wrap: wrap;
    }
    .entries {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .entries > li {
      border-bottom: 1px solid var(--border);
      padding: 4px 0;
    }
    summary {
      display: flex;
      align-items: center;
      gap: 10px;
      cursor: pointer;
    }
    .symbol {
      width: 18px;
      text-align: center;
      font-weight: 700;
      font-family: var(--font-mono);
    }
    .symbol.added {
      color: var(--ok);
    }
    .symbol.removed {
      color: var(--danger);
    }
    .symbol.changed {
      color: var(--warn);
    }
    .details {
      margin: 4px 0 4px 46px;
      padding: 0;
      list-style: none;
      font-size: 12px;
    }
  `,
})
export class ScanDiffView {
  protected readonly store = inject(NetworkScannerStore);
  /** A pair chosen elsewhere (history of the reports); wins over the default pair. */
  readonly pair = input<readonly [number, number] | null>(null);
  protected readonly a = signal<number | null>(null);
  protected readonly b = signal<number | null>(null);

  protected readonly candidates = computed(() =>
    this.store.scans().filter((s) => s.status === 'finished' || s.status === 'stopped'),
  );
  protected readonly counts = computed(() => {
    const diff = this.store.diff();
    return diff ? diffCounts(diff) : { added: 0, removed: 0, changed: 0, moved: 0, unchanged: 0 };
  });
  /** Only what changed; unchanged hosts are counted, not listed. */
  protected readonly entries = computed(() => {
    const diff = this.store.diff();
    return diff ? diffEntries(diff) : [];
  });

  constructor() {
    effect(() => {
      const p = this.pair();
      if (p) untracked(() => (this.a.set(p[0]), this.b.set(p[1])));
    });
    // the default pair once the history is there
    effect(() => {
      const pair = defaultPair(this.store.scans(), this.store.activeScanId());
      untracked(() => {
        if (pair && this.a() === null && this.b() === null) {
          this.a.set(pair[0]);
          this.b.set(pair[1]);
        }
      });
    });
    effect(() => {
      const a = this.a();
      const b = this.b();
      if (a !== null && b !== null && a !== b) untracked(() => void this.store.compare(a, b));
    });
  }

  protected label(scan: { startedAt: number; label: string }): string {
    return `${formatDateTime(scan.startedAt)} · ${scan.label}`;
  }
}
