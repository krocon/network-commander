import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Trash2 } from 'lucide';
import { LanInterface, LanRange } from '../../core/models/models';
import { SettingsService } from '../../core/settings/settings.service';
import { Icon } from '../../shared/icon';
import { LanStore } from './lan.store';
import {
  defaultRange,
  rangeError,
  rangeLabel,
  rangeSize,
  rangesFor,
  sameRange,
} from './scan-setup-logic';

/**
 * Where to scan: the interface (with what the system says about it) and, if wanted, a part of its
 * network; ranges can be kept for later. „Scannen“ stores the choice and starts a scan.
 */
@Component({
  selector: 'app-scan-setup-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <dialog #dialog aria-labelledby="setup-iface" (close)="close()">
      <form (submit)="scan($event)">
        <div class="halves">
          <section aria-labelledby="setup-iface">
            <h2 id="setup-iface">Alle Schnittstellen</h2>
            <p class="dim center">({{ names() }})</p>
            <select
              aria-label="Netzwerkschnittstelle"
              (change)="chooseInterface($any($event.target).value)"
            >
              @for (i of lan.interfaces(); track i.name) {
                <option [value]="i.name" [selected]="i.name === ifaceName()">
                  {{ i.name }}{{ i.hardwarePort ? ' – ' + i.hardwarePort : '' }}
                </option>
              }
            </select>
            @if (iface(); as i) {
              <dl>
                <dt>Name</dt>
                <dd>{{ i.hardwarePort ?? '–' }}{{ i.isDefault ? ' (Standard-Route)' : '' }}</dd>
                <dt>MAC</dt>
                <dd class="mono">{{ i.mac ?? '–' }}</dd>
                <dt>IP / Maske</dt>
                <dd class="mono">{{ i.address }}<span class="gap"></span>{{ i.netmask }}</dd>
                <dt>Gateway</dt>
                <dd class="mono">{{ i.gateway ?? '–' }}</dd>
              </dl>
            } @else {
              <p class="dim">Keine Schnittstelle mit IPv4-Adresse gefunden.</p>
            }
          </section>
          <section aria-labelledby="setup-range">
            <h2 id="setup-range">Teilbereich</h2>
            <p class="dim center">{{ sizeText() }}</p>
            <div class="saved">
              <select
                aria-label="Gespeicherte Bereiche"
                (change)="pickSaved($any($event.target).value)"
              >
                <option value="" [selected]="savedValue() === ''">
                  {{
                    saved().length === 0
                      ? 'Keine gespeicherten Bereiche'
                      : 'Gespeicherter Bereich …'
                  }}
                </option>
                @for (r of saved(); track rangeLabel(r)) {
                  <option [value]="rangeLabel(r)" [selected]="rangeLabel(r) === savedValue()">
                    {{ rangeLabel(r) }}
                  </option>
                }
              </select>
              <button
                type="button"
                class="icon"
                title="Gespeicherten Bereich löschen"
                aria-label="Gespeicherten Bereich löschen"
                [disabled]="savedValue() === ''"
                (click)="deleteSaved()"
              >
                <app-icon [icon]="trash" [size]="16" />
              </button>
            </div>
            <div class="range">
              <label for="setup-from">Von</label>
              <input
                #from
                id="setup-from"
                type="text"
                spellcheck="false"
                inputmode="decimal"
                [class.invalid]="error() !== null"
                [value]="first()"
                (input)="first.set($any($event.target).value)"
              />
              <button type="button" class="outline" [disabled]="!canSave()" (click)="save()">
                Speichern
              </button>
              <label for="setup-to">Bis</label>
              <input
                id="setup-to"
                type="text"
                spellcheck="false"
                inputmode="decimal"
                [class.invalid]="error() !== null"
                [value]="last()"
                (input)="last.set($any($event.target).value)"
              />
              <button type="button" class="outline" [disabled]="!iface()" (click)="reset()">
                Zurücksetzen
              </button>
            </div>
            @if (error(); as e) {
              <p class="error" role="alert">{{ e }}</p>
            }
          </section>
        </div>
        <div class="buttons">
          <button type="submit" class="primary" [disabled]="!iface() || error() !== null">
            Scannen
          </button>
          <button type="button" class="outline" (click)="close()">Schließen</button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    dialog {
      width: 820px;
      max-width: calc(100vw - 40px);
      padding: 22px 26px 18px;
      color: var(--text);
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: 0 16px 48px rgb(0 0 0 / 45%);
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 40%);
    }
    .halves {
      display: grid;
      grid-template-columns: 1fr 1fr;
    }
    section {
      display: grid;
      align-content: start;
      gap: 10px;
      padding: 0 22px;
    }
    section + section {
      border-left: 1px solid var(--border);
    }
    h2 {
      font-size: 16px;
      text-align: center;
    }
    .center {
      text-align: center;
      margin: -6px 0 0;
      min-height: 1.4em;
    }
    select {
      width: 100%;
      padding: 5px 8px;
    }
    dl {
      display: grid;
      grid-template-columns: 90px 1fr;
      gap: 8px 10px;
      margin: 6px 0 0;
    }
    dt {
      color: var(--text-dim);
      text-align: right;
    }
    dd {
      margin: 0;
      user-select: text;
      -webkit-user-select: text;
    }
    .gap {
      display: inline-block;
      width: 24px;
    }
    .saved {
      display: flex;
      gap: 6px;
    }
    button.icon {
      display: inline-flex;
      align-items: center;
      padding: 4px 6px;
    }
    .range {
      display: grid;
      grid-template-columns: auto 1fr auto;
      align-items: center;
      gap: 8px 10px;
      margin-top: 6px;
    }
    .range label {
      text-align: right;
    }
    .range input {
      font-family: var(--font-mono);
      padding: 5px 8px;
    }
    .error {
      margin: 0;
      color: var(--danger);
    }
    .buttons {
      display: flex;
      justify-content: center;
      gap: 14px;
      margin-top: 22px;
    }
    .buttons button {
      min-width: 110px;
      padding: 5px 16px;
    }
  `,
})
export class ScanSetupDialog implements AfterViewInit {
  /** `true`: a scan was started; `false`: closed without. */
  readonly closed = output<boolean>();

  protected readonly lan = inject(LanStore);
  private readonly settings = inject(SettingsService);
  protected readonly trash = Trash2;
  protected readonly rangeLabel = rangeLabel;

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly fromInput = viewChild<ElementRef<HTMLInputElement>>('from');
  private done = false;

  protected readonly ifaceName = signal(this.initialInterface());
  protected readonly iface = computed<LanInterface | null>(
    () => this.lan.interfaces().find((i) => i.name === this.ifaceName()) ?? null,
  );
  protected readonly first = signal('');
  protected readonly last = signal('');
  protected readonly names = computed(() =>
    this.lan
      .interfaces()
      .map((i) => i.name)
      .join(', '),
  );
  protected readonly error = computed(() => {
    const i = this.iface();
    return i ? rangeError(this.first(), this.last(), i) : null;
  });
  protected readonly range = computed<LanRange>(() => ({
    first: this.first().trim(),
    last: this.last().trim(),
  }));
  protected readonly saved = computed(() => {
    const i = this.iface();
    return i ? rangesFor(this.settings.settings().savedRanges, i) : [];
  });
  protected readonly savedValue = computed(() => {
    const match = this.saved().find((r) => sameRange(r, this.range()));
    return match ? rangeLabel(match) : '';
  });
  protected readonly canSave = computed(
    () => this.iface() !== null && this.error() === null && this.savedValue() === '',
  );
  protected readonly sizeText = computed(() => {
    if (this.error() !== null || !this.iface()) return '';
    const n = rangeSize(this.range());
    return n === 1 ? '1 Adresse' : `${n} Adressen`;
  });

  constructor() {
    const s = this.settings.settings();
    const i = this.lan.interfaces().find((x) => x.name === this.ifaceName());
    const start = s.scanRange ?? (i ? defaultRange(i) : null);
    if (start) {
      this.first.set(start.first);
      this.last.set(start.last);
    }
  }

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
    this.fromInput()?.nativeElement.select();
  }

  /** The interface of the settings, else the default route's, else the first. */
  private initialInterface(): string {
    const list = this.lan.interfaces();
    const wanted = this.settings.settings().scanInterface;
    return (
      list.find((i) => i.name === wanted)?.name ??
      list.find((i) => i.isDefault)?.name ??
      list[0]?.name ??
      ''
    );
  }

  protected chooseInterface(name: string): void {
    this.ifaceName.set(name);
    this.reset();
  }

  /** Back to the whole network of the interface. */
  protected reset(): void {
    const i = this.iface();
    if (!i) return;
    this.first.set(i.first);
    this.last.set(i.last);
  }

  protected pickSaved(label: string): void {
    const range = this.saved().find((r) => rangeLabel(r) === label);
    if (!range) return;
    this.first.set(range.first);
    this.last.set(range.last);
  }

  protected save(): void {
    if (!this.canSave()) return;
    this.settings.update({
      savedRanges: [...this.settings.settings().savedRanges, this.range()],
    });
  }

  protected deleteSaved(): void {
    const current = this.range();
    this.settings.update({
      savedRanges: this.settings.settings().savedRanges.filter((r) => !sameRange(r, current)),
    });
  }

  protected scan(event: Event): void {
    event.preventDefault();
    const i = this.iface();
    if (!i || this.error() !== null) return;
    const whole = sameRange(this.range(), defaultRange(i));
    this.settings.update({
      // the interface of the default route stays automatic (it follows Wi-Fi and cable)
      scanInterface: i.isDefault ? null : i.name,
      scanRange: whole ? null : this.range(),
    });
    void this.lan.start();
    this.finish(true);
  }

  protected close(): void {
    this.finish(false);
  }

  private finish(scanned: boolean): void {
    if (this.done) return;
    this.done = true;
    this.closed.emit(scanned);
    const dialog = this.dialog().nativeElement;
    if (dialog.open) dialog.close();
  }
}
