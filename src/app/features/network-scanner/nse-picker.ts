import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { ShieldAlert, X } from 'lucide';
import { describeError, toAppError } from '../../core/errors/app-error';
import { NseScript } from '../../core/models/scanner.models';
import { Icon } from '../../shared/icon';
import { TextViewer } from '../../shared/text-viewer';
import {
  NSE_PRESETS,
  NsePreset,
  categories,
  filterScripts,
  isDangerous,
  presetScripts,
  toggleScript,
} from './nse-logic';
import { NetworkScannerStore } from './scanner.store';

/** Shown at once; more come with a narrower filter. */
const LIST_LIMIT = 300;

/**
 * Picks NSE scripts and categories of the local Nmap: search, category, quick groups, and the
 * read-only source of a script. Scripts that may disturb are marked with a symbol and text.
 */
@Component({
  selector: 'app-nse-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, TextViewer],
  template: `
    <div class="backdrop" tabindex="-1" (click)="cancel()" (keydown.escape)="cancel()"></div>
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nse-title"
      tabindex="-1"
      (keydown.escape)="cancel()"
    >
      <header>
        <h2 id="nse-title">NSE-Skripte</h2>
        <span class="dim">{{ chosen().length }} gewählt</span>
        <span class="grow"></span>
        <button type="button" aria-label="Schließen" (click)="cancel()">
          <app-icon [icon]="icons.close" [size]="14" />
        </button>
      </header>
      @if (store.catalogLoading()) {
        <p class="dim pad">Skripte werden gelesen …</p>
      } @else if (scripts().length === 0) {
        <p class="pad" role="status">
          Keine NSE-Skripte gefunden. Ist Nmap installiert, liegen die Skripte üblicherweise in
          <code>share/nmap/scripts</code> neben Nmap.
        </p>
      } @else {
        <div class="tools">
          <input
            #search
            type="search"
            placeholder="Skript suchen …"
            aria-label="Skript suchen"
            [value]="query()"
            (input)="query.set(search.value)"
          />
          <select aria-label="Kategorie" (change)="category.set($any($event.target).value)">
            <option value="" [selected]="category() === ''">alle Kategorien</option>
            @for (c of allCategories(); track c.name) {
              <option [value]="c.name" [selected]="category() === c.name">
                {{ c.name }} ({{ c.count }}){{ dangerous(c.name) ? ' ⚠' : '' }}
              </option>
            }
          </select>
          @if (category()) {
            <button type="button" class="outline" (click)="toggle(category())">
              {{ chosen().includes(category()) ? 'Kategorie abwählen' : 'Ganze Kategorie wählen' }}
            </button>
          }
        </div>
        <div class="presets" role="group" aria-label="Schnellgruppen">
          @for (preset of presets; track preset.id) {
            <button
              type="button"
              class="chip"
              [disabled]="presetNames(preset).length === 0"
              (click)="addPreset(preset)"
            >
              + {{ preset.label }}
            </button>
          }
        </div>
        @if (chosen().length > 0) {
          <div class="chosen" aria-label="Gewählt">
            @for (name of chosen(); track name) {
              <button
                type="button"
                class="chip on"
                (click)="toggle(name)"
                [attr.aria-label]="name + ' entfernen'"
              >
                {{ dangerous(name) ? '⚠ ' : '' }}{{ name }} ×
              </button>
            }
          </div>
        }
        @if (anyDangerous()) {
          <p class="warn" role="note">
            <app-icon [icon]="icons.shield" [size]="14" />
            Gewählte Skripte gehören zu intrusive/vuln/exploit/brute/dos: Sie können Dienste stören,
            Konten sperren oder Alarme auslösen. Der Start verlangt eine zweite Bestätigung.
          </p>
        }
        <div class="body">
          <ul class="list" aria-label="Skripte">
            @for (script of shown(); track script.name) {
              <li [class.active]="preview() === script.name">
                <label>
                  <input
                    type="checkbox"
                    [checked]="chosen().includes(script.name)"
                    (change)="toggle(script.name)"
                  />
                  <span class="mono">{{ script.name }}</span>
                  @if (dangerous(script.name)) {
                    <span class="danger" title="kann stören">⚠ störend</span>
                  }
                </label>
                <button type="button" class="link" (click)="showSource(script.name)">
                  Quelltext
                </button>
                <small class="dim">{{ script.categories.join(', ') }}</small>
                @if (script.description) {
                  <small>{{ script.description }}</small>
                }
              </li>
            }
            @if (filtered().length > shown().length) {
              <li class="dim">
                … {{ filtered().length - shown().length }} weitere, Suche eingrenzen
              </li>
            }
          </ul>
          <section class="source" aria-label="Quelltext">
            @if (preview(); as name) {
              <h3 class="mono">{{ name }}.nse</h3>
              @if (sourceError(); as error) {
                <p class="error" role="alert">{{ error }}</p>
              } @else {
                <app-text-viewer
                  class="viewer"
                  language="lua"
                  [label]="name + '.nse'"
                  [text]="source()"
                />
              }
            } @else {
              <p class="dim pad">„Quelltext“ zeigt ein Skript, ohne es auszuführen.</p>
            }
          </section>
        </div>
      }
      <footer>
        <span class="dim">{{ store.catalog()?.scriptsDir ?? '' }}</span>
        <span class="grow"></span>
        <button type="button" class="outline" (click)="cancel()">Abbrechen</button>
        <button type="button" class="primary" (click)="done.emit(chosen())">Übernehmen</button>
      </footer>
    </div>
  `,
  styles: `
    .backdrop {
      position: fixed;
      inset: 0;
      z-index: 40;
      background: rgb(0 0 0 / 45%);
    }
    .dialog {
      position: fixed;
      z-index: 41;
      inset: 5vh 5vw;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 12px 40px rgb(0 0 0 / 40%);
      min-height: 0;
    }
    header,
    footer,
    .tools,
    .presets,
    .chosen {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      flex-wrap: wrap;
    }
    header h2 {
      font-size: 15px;
    }
    .grow {
      flex: 1;
    }
    .pad {
      padding: 14px;
      flex: 1;
    }
    .tools input {
      width: 260px;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .chip.on {
      background: var(--row-selected);
    }
    .warn {
      display: flex;
      gap: 6px;
      align-items: center;
      color: var(--warn);
      margin: 0 14px;
    }
    .body {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
      gap: 10px;
      padding: 0 14px;
    }
    .list {
      list-style: none;
      margin: 0;
      padding: 0;
      overflow: auto;
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }
    .list li {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 2px 8px;
      padding: 5px 8px;
      border-bottom: 1px solid var(--border);
    }
    .list li.active {
      background: var(--row-selected);
    }
    .list label {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .list small {
      grid-column: 1 / -1;
    }
    .danger {
      font-size: 11px;
      color: var(--danger);
    }
    .link {
      color: var(--accent);
    }
    .source {
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .source h3 {
      font-size: 12px;
      margin: 0 0 6px;
    }
    .viewer {
      flex: 1;
      border: 1px solid var(--border);
    }
    .error {
      color: var(--danger);
    }
    footer {
      border-top: 1px solid var(--border);
    }
  `,
})
export class NsePicker implements OnDestroy {
  readonly selected = input<readonly string[]>([]);
  readonly done = output<string[]>();
  readonly cancelled = output<void>();

  protected readonly store = inject(NetworkScannerStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly before = document.activeElement as HTMLElement | null;

  protected readonly icons = { close: X, shield: ShieldAlert };
  protected readonly presets = NSE_PRESETS;
  protected readonly query = signal('');
  protected readonly category = signal('');
  protected readonly picked = signal<string[] | null>(null);
  protected readonly chosen = computed(() => this.picked() ?? [...this.selected()]);
  protected readonly preview = signal<string | null>(null);
  protected readonly source = signal('');
  protected readonly sourceError = signal<string | null>(null);

  protected readonly scripts = computed<readonly NseScript[]>(
    () => this.store.catalog()?.scripts ?? [],
  );
  protected readonly allCategories = computed(() => categories(this.scripts()));
  protected readonly filtered = computed(() =>
    filterScripts(this.scripts(), this.query(), this.category()),
  );
  protected readonly shown = computed(() => this.filtered().slice(0, LIST_LIMIT));
  protected readonly anyDangerous = computed(() =>
    this.chosen().some((n) => isDangerous(n, this.scripts())),
  );

  constructor() {
    void this.store.loadCatalog();
    afterNextRender(() => this.host.querySelector<HTMLElement>('.dialog')?.focus());
  }

  ngOnDestroy(): void {
    if (this.before?.isConnected) setTimeout(() => this.before?.focus());
  }

  protected dangerous(name: string): boolean {
    return isDangerous(name, this.scripts());
  }

  protected presetNames(preset: NsePreset): string[] {
    return presetScripts(preset, this.scripts());
  }

  protected toggle(name: string): void {
    this.picked.set(toggleScript(this.chosen(), name));
  }

  protected addPreset(preset: NsePreset): void {
    const next = [...this.chosen()];
    for (const name of this.presetNames(preset)) if (!next.includes(name)) next.push(name);
    this.picked.set(next);
  }

  protected async showSource(name: string): Promise<void> {
    this.preview.set(name);
    this.source.set('');
    this.sourceError.set(null);
    try {
      const text = await this.store.nseSource(name);
      if (this.preview() === name) this.source.set(text);
    } catch (e) {
      if (this.preview() === name) this.sourceError.set(describeError(toAppError(e)));
    }
  }

  protected cancel(): void {
    this.cancelled.emit();
  }
}
