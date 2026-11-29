import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { ChevronDown, Radar, SlidersHorizontal, Square } from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { I18n } from '../../core/i18n/i18n.service';
import { IDLE_PORT_SCAN, PortScanState } from '../../core/models/models';
import { Icon } from '../../shared/icon';
import { portsText } from './lan-logic';
import { portProgress, portProgressText } from './port-scan-logic';

/** „Port-Scan ▾“ in the details: start, stop, set up; progress and result of the device shown. */
@Component({
  selector: 'app-port-scan-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <section class="ports" [attr.aria-label]="t().ports.portScan">
      <div class="split">
        @if (scanHere()) {
          <button type="button" class="outline" (click)="stop.emit()">
            <app-icon [icon]="square" [size]="14" /> {{ t().ports.stop }}
          </button>
        } @else {
          <button
            type="button"
            class="outline"
            [title]="actions.hint('PORT_SCAN_START')"
            [disabled]="!ip()"
            (click)="start.emit()"
          >
            <app-icon [icon]="radar" [size]="14" /> {{ t().ports.portScan }}
          </button>
        }
        <button
          #portsButton
          type="button"
          class="outline chevron"
          [title]="t().ports.menu"
          [attr.aria-label]="t().ports.menu"
          aria-haspopup="menu"
          [attr.aria-expanded]="menu()"
          (click)="menu.set(!menu())"
        >
          <app-icon [icon]="chevron" [size]="14" />
        </button>
        @if (menu()) {
          <div
            class="backdrop"
            tabindex="-1"
            (click)="menu.set(false)"
            (keydown.escape)="menu.set(false)"
          ></div>
          <div
            class="menu"
            role="menu"
            [attr.aria-label]="t().ports.portScan"
            tabindex="-1"
            (keydown.escape)="menu.set(false); portsButton.focus()"
          >
            <button
              type="button"
              role="menuitem"
              [disabled]="!ip()"
              (click)="menu.set(false); start.emit()"
            >
              <app-icon [icon]="radar" [size]="14" />
              <span class="grow">{{ t().ports.start }}</span>
              <kbd>{{ actions.shortcut('PORT_SCAN_START') }}</kbd>
            </button>
            <button type="button" role="menuitem" (click)="menu.set(false); setup.emit()">
              <app-icon [icon]="sliders" [size]="14" />
              <span class="grow">{{ t().ports.setup }}</span>
              <kbd>{{ actions.shortcut('PORT_SCAN_SETUP') }}</kbd>
            </button>
          </div>
        }
      </div>
      <span class="dim what">{{ label() }}</span>
      @if (error(); as error) {
        <p class="error" role="alert">{{ error }}</p>
      }
      @if (ownScan(); as scan) {
        @if (scan.running) {
          <div
            class="progress"
            role="progressbar"
            [attr.aria-label]="t().ports.progress"
            aria-valuemin="0"
            aria-valuemax="100"
            [attr.aria-valuenow]="percent()"
          >
            <div [style.width.%]="percent()"></div>
          </div>
        }
        <p class="state" role="status">
          {{ scanText() }}
        </p>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    .ports {
      display: grid;
      gap: 6px;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .split {
      position: relative;
      display: flex;
      align-items: center;
      gap: 2px;
    }
    .split > button {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .chevron {
      padding-left: 4px;
      padding-right: 4px;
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
      min-width: 250px;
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
    .grow {
      flex: 1;
    }
    kbd {
      font: 11px var(--font-mono);
      color: var(--text-dim);
    }
    .what {
      font-size: 12px;
    }
    .error {
      margin: 0;
      color: var(--danger);
    }
    .state {
      margin: 0;
      user-select: text;
      -webkit-user-select: text;
    }
    .progress {
      height: 3px;
      background: var(--bg-hover);
      border-radius: 2px;
      overflow: hidden;
    }
    .progress div {
      height: 100%;
      background: var(--accent);
      transition: width 150ms linear;
    }
  `,
})
export class PortScanPanel {
  /** The device shown; `null` without an IPv4 address. */
  readonly ip = input<string | null>(null);
  /** The port scan of the app (of whichever device). */
  readonly scan = input<PortScanState>(IDLE_PORT_SCAN);
  readonly error = input<string | null>(null);
  /** What a port scan covers, in words. */
  readonly label = input('');
  readonly start = output<void>();
  readonly stop = output<void>();
  readonly setup = output<void>();

  protected readonly actions = inject(ActionService);
  protected readonly t = inject(I18n).t;
  protected readonly radar = Radar;
  protected readonly square = Square;
  protected readonly chevron = ChevronDown;
  protected readonly sliders = SlidersHorizontal;
  protected readonly menu = signal(false);

  /** The port scan, if it is of the device shown. */
  protected readonly ownScan = computed(() => {
    const scan = this.scan();
    const ip = this.ip();
    return ip && scan.ip === ip && scan.startedAt !== null ? scan : null;
  });
  protected readonly scanHere = computed(() => this.ownScan()?.running ?? false);
  protected readonly percent = computed(() => {
    const scan = this.ownScan();
    return scan ? Math.round(portProgress(scan) * 100) : 0;
  });
  protected readonly scanText = computed(() => {
    const scan = this.ownScan();
    if (!scan) return '';
    const m = this.t();
    const open = scan.open.length === 0 ? m.ports.noneOpen : m.ports.open(portsText(scan.open));
    if (scan.running) return `${portProgressText(scan, m)} · ${open}`;
    const how = scan.stopped
      ? m.ports.stoppedAfter(portProgressText(scan, m))
      : m.ports.finished(scan.label);
    return `${how} · ${open}`;
  });
}
