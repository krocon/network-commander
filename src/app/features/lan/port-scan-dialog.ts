import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { I18n } from '../../core/i18n/i18n.service';
import { PORT_TOP_MAX, PortScanSettings } from '../../core/settings/settings.models';
import { portScanError } from './port-scan-logic';

/** What the dialog ends with: the setting, and whether to scan now; nothing when cancelled. */
export interface PortScanResult {
  readonly settings: PortScanSettings;
  readonly scan: boolean;
}

/** „Port-Scan einrichten“: the most common ports, all ports, or an own list. */
@Component({
  selector: 'app-port-scan-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dialog aria-labelledby="ports-title" (close)="cancel()">
      <form method="dialog" (submit)="finish($event, true)">
        <h2 id="ports-title">{{ t().ports.dialogTitle }}</h2>
        @if (subject()) {
          <p class="dim">{{ subject() }}</p>
        }
        <fieldset>
          <legend class="sr-only">{{ t().ports.which }}</legend>
          <label class="choice">
            <input
              type="radio"
              name="kind"
              value="common"
              [checked]="draft().kind === 'common'"
              (change)="set({ kind: 'common' })"
            />
            {{ t().ports.the }}
            <input
              class="top"
              type="number"
              min="1"
              [max]="topMax"
              [attr.aria-label]="t().ports.countLabel"
              [value]="draft().top"
              (focus)="set({ kind: 'common' })"
              (input)="set({ kind: 'common', top: $any($event.target).valueAsNumber })"
            />
            {{ t().ports.mostCommon }}
          </label>
          <label class="choice">
            <input
              type="radio"
              name="kind"
              value="all"
              [checked]="draft().kind === 'all'"
              (change)="set({ kind: 'all' })"
            />
            {{ t().ports.all }}
          </label>
          <label class="choice">
            <input
              type="radio"
              name="kind"
              value="list"
              [checked]="draft().kind === 'list'"
              (change)="set({ kind: 'list' })"
            />
            {{ t().ports.these }}
          </label>
          <input
            class="list mono"
            type="text"
            spellcheck="false"
            [attr.aria-label]="t().ports.ownPorts"
            placeholder="80, 443, 1000-1100"
            [value]="draft().list"
            (focus)="set({ kind: 'list' })"
            (input)="set({ kind: 'list', list: $any($event.target).value })"
          />
        </fieldset>
        <p class="dim">{{ t().ports.note }}</p>
        @if (error(); as error) {
          <p class="error" role="alert">{{ error }}</p>
        }
        <div class="buttons">
          <span class="grow"></span>
          <button type="button" class="outline" (click)="finish($event, false)">
            {{ t().common.close }}
          </button>
          <button type="submit" class="primary" [disabled]="!!error() || !canScan()">
            {{ t().common.scan }}
          </button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    dialog {
      width: 480px;
      max-width: calc(100vw - 40px);
      padding: 16px 18px;
      color: var(--text);
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 12px 40px rgb(0 0 0 / 40%);
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 45%);
    }
    form {
      display: grid;
      gap: 10px;
    }
    h2 {
      font-size: 16px;
    }
    p {
      margin: 0;
    }
    fieldset {
      display: grid;
      gap: 8px;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .choice {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .top {
      width: 80px;
    }
    .list {
      margin-left: 24px;
    }
    .error {
      color: var(--danger);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
    .buttons {
      display: flex;
      gap: 8px;
      margin-top: 4px;
    }
    .grow {
      flex: 1;
    }
  `,
})
export class PortScanDialog implements AfterViewInit {
  readonly initial = input.required<PortScanSettings>();
  /** The device, as a line under the title. */
  readonly subject = input('');
  /** A device with an IPv4 address is chosen. */
  readonly canScan = input(true);
  /** The result, or `null` when cancelled. */
  readonly closed = output<PortScanResult | null>();

  protected readonly t = inject(I18n).t;
  protected readonly topMax = PORT_TOP_MAX;
  private readonly change = signal<Partial<PortScanSettings>>({});
  protected readonly draft = computed<PortScanSettings>(() => ({
    ...this.initial(),
    ...this.change(),
  }));
  protected readonly error = computed(() => portScanError(this.draft(), this.t()));
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private done = false;

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
  }

  protected set(change: Partial<PortScanSettings>): void {
    this.change.update((c) => ({ ...c, ...change }));
  }

  /** Keeps a valid setting; scans when asked to and a device is chosen. */
  protected finish(event: Event, scan: boolean): void {
    event.preventDefault();
    if (this.error()) {
      if (scan) return;
      this.end(null);
      return;
    }
    this.end({ settings: this.draft(), scan: scan && this.canScan() });
  }

  protected cancel(): void {
    this.end(null);
  }

  private end(result: PortScanResult | null): void {
    if (this.done) return;
    this.done = true;
    this.closed.emit(result);
    const dialog = this.dialog().nativeElement;
    if (dialog.open) dialog.close();
  }
}
