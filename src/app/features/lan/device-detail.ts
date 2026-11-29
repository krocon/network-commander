import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { Pencil } from 'lucide';
import { I18n } from '../../core/i18n/i18n.service';
import { IDLE_PORT_SCAN, LanNetwork, PortScanState } from '../../core/models/models';
import { DeviceLabel } from '../../core/settings/settings.models';
import { Icon } from '../../shared/icon';
import { DeviceRow, pingText, portsText, roleText } from './lan-logic';
import { PortScanPanel } from './port-scan-panel';

interface Line {
  readonly label: string;
  readonly values: readonly string[];
  readonly mono?: boolean;
}

/** The right panel: everything known about the chosen device, and the network scanned. */
@Component({
  selector: 'app-device-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, PortScanPanel],
  template: `
    @if (row(); as r) {
      <header>
        <h2 [title]="r.hostname || r.ipv4">{{ r.hostname || r.ipv4 || r.mac }}</h2>
        <button type="button" class="outline" (click)="editName.emit()">
          <app-icon [icon]="pencil" [size]="14" /> {{ t().common.name }}
        </button>
      </header>
      <dl>
        @for (line of lines(); track line.label) {
          <dt>{{ line.label }}</dt>
          <dd [class.mono]="line.mono">
            @for (value of line.values; track $index) {
              <div>{{ value }}</div>
            } @empty {
              <span class="dim">–</span>
            }
          </dd>
        }
      </dl>
      @defer (on idle) {
        <app-port-scan-panel
          [ip]="r.ipv4"
          [scan]="portScan()"
          [error]="portScanError()"
          [label]="portScanLabel()"
          (start)="startPortScan.emit()"
          (stop)="stopPortScan.emit()"
          (setup)="setupPortScan.emit()"
        />
      }
      @if (label()?.comment; as comment) {
        <p class="comment">{{ comment }}</p>
      }
    } @else {
      <p class="dim empty">{{ t().detail.choose }}</p>
    }
    @if (network(); as net) {
      <section [attr.aria-label]="t().detail.scannedNetwork">
        <h3>{{ t().detail.network }}</h3>
        <dl>
          <dt>{{ t().detail.interface }}</dt>
          <dd class="mono">{{ net.interface }}</dd>
          <dt>{{ t().detail.thisAddress }}</dt>
          <dd class="mono">{{ net.address }}/{{ net.prefix }}</dd>
          <dt>{{ t().detail.macAddress }}</dt>
          <dd class="mono">{{ net.mac ?? '–' }}</dd>
          <dt>{{ t().detail.router }}</dt>
          <dd class="mono">{{ net.gateway ?? '–' }}</dd>
          <dt>{{ t().detail.range }}</dt>
          <dd class="mono">{{ net.first }} – {{ net.last }}</dd>
        </dl>
      </section>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 12px 14px;
      overflow: auto;
      background: var(--bg-panel);
      min-width: 0;
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    h2 {
      flex: 1;
      font-size: 15px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    header button {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    h3 {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-dim);
      margin-bottom: 6px;
    }
    dl {
      display: grid;
      grid-template-columns: 110px 1fr;
      gap: 5px 10px;
      margin: 0;
    }
    dt {
      color: var(--text-dim);
      text-align: right;
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
      user-select: text;
      -webkit-user-select: text;
    }
    .comment {
      margin: 0;
      padding: 8px 10px;
      border-left: 3px solid var(--accent);
      background: var(--bg-raised);
      white-space: pre-wrap;
      user-select: text;
      -webkit-user-select: text;
    }
    section {
      margin-top: auto;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .empty {
      margin: 0;
    }
  `,
})
export class DeviceDetail {
  readonly row = input<DeviceRow | null>(null);
  readonly label = input<DeviceLabel | null>(null);
  readonly network = input<LanNetwork | null>(null);
  readonly editName = output<void>();
  /** The port scan of the app (of whichever device). */
  readonly portScan = input<PortScanState>(IDLE_PORT_SCAN);
  readonly portScanError = input<string | null>(null);
  /** What a port scan covers, in words. */
  readonly portScanLabel = input('');
  readonly startPortScan = output<void>();
  readonly stopPortScan = output<void>();
  readonly setupPortScan = output<void>();

  protected readonly t = inject(I18n).t;
  protected readonly pencil = Pencil;

  protected readonly lines = computed<Line[]>(() => {
    const r = this.row();
    if (!r) return [];
    const m = this.t();
    const t = m.detail;
    const d = r.device;
    const one = (v: string | null | undefined) => (v ? [v] : []);
    const role = roleText(d, m);
    return [
      { label: t.ipv4, values: one(d.ipv4), mono: true },
      { label: t.ipv6, values: [...d.ipv6Local, ...d.ipv6Global], mono: true },
      { label: t.macAddress, values: one(d.mac), mono: true },
      {
        label: t.vendor,
        values: d.vendor ? [d.vendor] : d.randomMac ? [t.privateMac] : [],
      },
      { label: t.ping, values: d.pingMs === null ? [t.noAnswer] : [pingText(d.pingMs)] },
      ...(role ? [{ label: t.role, values: [role] }] : []),
      ...(this.label()?.name ? [{ label: t.ownName, values: one(this.label()?.name) }] : []),
      { label: t.dnsName, values: one(d.dnsName) },
      { label: t.mdnsName, values: one(d.mdnsName) },
      { label: t.smbName, values: one(d.netbiosName) },
      { label: t.smbDomain, values: one(d.netbiosGroup) },
      {
        label: t.tcpPorts,
        values:
          d.openPorts === null
            ? []
            : [d.openPorts.length > 0 ? portsText(d.openPorts) : t.noneOpen],
      },
    ];
  });
}
