import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FolderOpen, Play, RefreshCw, Save, Square, Trash2 } from 'lucide';
import { describeError } from '../../core/errors/app-error';
import { CaptureExportFormat, ExportScope } from '../../core/models/capture.models';
import { ToolsStore } from '../../core/state/tools.store';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { formatBitrate, formatBytes, formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { SplitterComponent } from '../../shared/splitter';
import { StatusBadge } from '../../shared/status-badge';
import { CaptureStats } from './capture-stats';
import { CaptureStore } from './capture.store';
import { DisplayFilterBar } from './display-filter-bar';
import { PacketDetail } from './packet-detail';
import { PacketTable } from './packet-table';
import { TcpAnalysis } from './tcp-analysis';
import { TcpStreamDialog } from './tcp-stream-dialog';

type View = 'packets' | 'stats' | 'tcp';

/**
 * Packet Analyzer with TShark: live capture to a PCAPNG file, opening files, the packet table with
 * display filter, decoded packets, statistics and TCP analysis. Without capture rights, files can
 * still be opened and analysed.
 */
@Component({
  selector: 'app-packet-analyzer-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CaptureStats,
    ConfirmDialog,
    DisplayFilterBar,
    Icon,
    PacketDetail,
    PacketTable,
    RouterLink,
    SplitterComponent,
    StatusBadge,
    TcpAnalysis,
    TcpStreamDialog,
  ],
  host: { class: 'analyzer' },
  template: `
    <header>
      <h1>Packet Analyzer</h1>
      @if (tshark(); as t) {
        <app-status-badge [kind]="t.available ? 'online' : 'offline'">
          TShark {{ t.available ? (t.version ?? '') : 'nicht gefunden' }}
        </app-status-badge>
      }
      <span class="grow"></span>
      <div class="tabs" role="tablist" aria-label="Ansicht">
        @for (v of views; track v.id) {
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="view() === v.id"
            [attr.aria-pressed]="view() === v.id"
            (click)="view.set(v.id)"
          >
            {{ v.label }}
          </button>
        }
      </div>
    </header>

    @if (tools.detected() && !available()) {
      <section class="card notice" role="status">
        <h2>TShark fehlt</h2>
        <p>
          Der Packet Analyzer braucht TShark (Teil von Wireshark).
          <a routerLink="/integrations">Tools &amp; Integrations</a> zeigt, wie es sich einrichten
          lässt.
        </p>
      </section>
    }
    @if (store.interfaces(); as list) {
      @if (list.permission.status !== 'ok') {
        <section class="card notice" role="status">
          <h2>Rechte für den Live-Mitschnitt</h2>
          <p>{{ list.permission.message }}</p>
          @if (list.permission.hint; as hint) {
            <p class="dim">{{ hint }}</p>
          }
          <p class="dim">
            PCAP- und PCAPNG-Dateien lassen sich ohne diese Rechte öffnen und analysieren.
          </p>
        </section>
      }
    }

    <section class="card controls" aria-label="Mitschnitt">
      <form class="row" (submit)="$event.preventDefault(); start()">
        <label>
          <span class="dim">Interface</span>
          <select
            [disabled]="!available() || !!store.running()"
            (change)="iface.set($any($event.target).value)"
          >
            @for (i of store.interfaces()?.interfaces ?? []; track i.name) {
              <option [value]="i.name" [selected]="iface() === i.name">
                {{ i.description ? i.description + ' (' + i.name + ')' : i.name }}
              </option>
            } @empty {
              <option value="">
                {{ store.interfacesLoading() ? 'wird geladen …' : 'keine Interfaces' }}
              </option>
            }
          </select>
        </label>
        <button
          type="button"
          class="outline"
          aria-label="Interfaces neu laden"
          [disabled]="!available()"
          (click)="store.loadInterfaces()"
        >
          <app-icon [icon]="icons.reload" [size]="14" />
        </button>
        <label class="grow-field">
          <span class="dim">Capture-Filter (BPF)</span>
          <input
            type="text"
            class="mono"
            spellcheck="false"
            placeholder="z. B. tcp port 443 or udp port 53"
            [value]="captureFilter()"
            (input)="captureFilter.set($any($event.target).value)"
          />
        </label>
        <label>
          <span class="dim">Max. Pakete</span>
          <input
            type="number"
            min="1"
            class="small"
            placeholder="∞"
            [value]="maxPackets()"
            (input)="maxPackets.set($any($event.target).value)"
          />
        </label>
        <label>
          <span class="dim">Max. Dauer (s)</span>
          <input
            type="number"
            min="1"
            class="small"
            placeholder="∞"
            [value]="maxSecs()"
            (input)="maxSecs.set($any($event.target).value)"
          />
        </label>
        @if (store.running()) {
          <button type="button" class="outline" (click)="store.stop()">
            <app-icon [icon]="icons.stop" [size]="14" /> Stoppen
          </button>
        } @else {
          <button type="submit" class="primary" [disabled]="!available() || !iface()">
            <app-icon [icon]="icons.play" [size]="14" /> Mitschnitt starten
          </button>
        }
        <button type="button" class="outline" [disabled]="!available()" (click)="store.openFile()">
          <app-icon [icon]="icons.open" [size]="14" /> Datei öffnen …
        </button>
      </form>
      @if (startError(); as e) {
        <p class="error" role="alert">{{ e }}</p>
      }
      <div class="row">
        <label class="grow-field">
          <span class="dim">Mitschnitt</span>
          <select
            [disabled]="store.captures().length === 0"
            (change)="store.open(+$any($event.target).value)"
          >
            @for (c of store.captures(); track c.id) {
              <option [value]="c.id" [selected]="c.id === store.activeId()">
                {{ time(c.startedAt) }} · {{ c.name }} ·
                {{ c.running ? 'läuft' : c.packetCount + ' Pakete'
                }}{{ c.isLive ? '' : ' (Datei)' }}
              </option>
            } @empty {
              <option value="">Noch kein Mitschnitt</option>
            }
          </select>
        </label>
        @if (store.active(); as c) {
          <button type="button" class="outline" [disabled]="c.running" (click)="saveAs()">
            <app-icon [icon]="icons.save" [size]="14" /> Speichern unter …
          </button>
          <label>
            <span class="dim">Export</span>
            <select #exportSel (change)="exportAs(exportSel.value); exportSel.value = ''">
              <option value="" selected>Exportieren …</option>
              <option value="pcapng:all">alle Pakete als PCAPNG</option>
              <option value="pcapng:filtered" [disabled]="!store.displayFilter()">
                gefilterte als PCAPNG
              </option>
              <option value="csv:filtered">Tabelle als CSV</option>
              <option value="json:filtered">Tabelle als JSON</option>
            </select>
          </label>
          <button type="button" class="outline" [disabled]="c.running" (click)="deleting.set(c.id)">
            <app-icon [icon]="icons.trash" [size]="14" /> Löschen
          </button>
        }
      </div>
      @if (store.active(); as c) {
        <dl class="stats" aria-live="off">
          @if (c.running && store.stats(); as s) {
            <div>
              <dt>Pakete</dt>
              <dd>{{ s.packetCount }}</dd>
            </div>
            <div>
              <dt>Pakete/s</dt>
              <dd>{{ s.packetsPerSec.toFixed(0) }}</dd>
            </div>
            <div>
              <dt>Bandbreite</dt>
              <dd>{{ bitrate(s.bytesPerSec * 8) }}</dd>
            </div>
            <div>
              <dt>Dauer</dt>
              <dd>{{ s.durationSecs.toFixed(0) }} s</dd>
            </div>
            <div>
              <dt>Datei</dt>
              <dd>{{ bytes(s.fileSizeBytes) }}</dd>
            </div>
          } @else {
            <div>
              <dt>Pakete</dt>
              <dd>{{ store.totalAll() || c.packetCount }}</dd>
            </div>
            <div>
              <dt>Bytes</dt>
              <dd>{{ bytes(c.byteCount) }}</dd>
            </div>
            <div>
              <dt>Datei</dt>
              <dd>{{ bytes(c.fileSizeBytes) }}</dd>
            </div>
            <div>
              <dt>Verworfen</dt>
              <dd>{{ c.dropped ?? '–' }}</dd>
            </div>
          }
          <div class="path">
            <dt>Datei</dt>
            <dd class="mono" [title]="c.filePath">{{ c.filePath }}</dd>
          </div>
        </dl>
        @if (c.error) {
          <p class="error" role="alert">{{ c.error }}</p>
        }
      }
      @if (notice(); as n) {
        <p class="dim" role="status">{{ n }}</p>
      }
      @if (store.error(); as e) {
        <p class="error" role="alert">{{ describe(e) }}</p>
      }
    </section>

    @if (store.activeId() !== null) {
      <app-display-filter-bar #filterBar class="filter" />
      @switch (view()) {
        @case ('packets') {
          <div class="work">
            <app-packet-table
              #table
              class="table"
              (followRequested)="following.set($event)"
              (filterRequested)="applyFilter($event)"
            />
            <app-splitter
              orientation="horizontal"
              pane="after"
              controls="packet-detail"
              label="Höhe der Paketdetails ändern"
              [size]="detailHeight()"
              [min]="120"
              [max]="700"
              (sizeChange)="detailHeight.set($event)"
            />
            <app-packet-detail
              id="packet-detail"
              class="detail"
              [style.height.px]="detailHeight()"
              (filterRequested)="applyFilter($event)"
            />
          </div>
        }
        @case ('stats') {
          <app-capture-stats class="work" (filter)="applyFilter($event)" (jump)="jump($event)" />
        }
        @case ('tcp') {
          <app-tcp-analysis
            class="work"
            (follow)="following.set($event)"
            (filter)="applyFilter($event)"
            (jump)="jump($event)"
          />
        }
      }
    } @else if (store.loaded()) {
      <p class="card dim">
        Noch kein Mitschnitt. Ein Interface wählen und starten oder eine PCAP-/PCAPNG-Datei öffnen.
      </p>
    }

    @if (following(); as stream) {
      <app-tcp-stream-dialog
        [stream]="stream"
        (closed)="following.set(null)"
        (filter)="applyFilter($event)"
      />
    }
    @if (deleting(); as id) {
      <app-confirm-dialog
        title="Mitschnitt löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="remove(id)"
        (cancelled)="deleting.set(null)"
      >
        <p>Der Eintrag mit Markierungen und Kommentaren wird entfernt.</p>
        @if (store.active()?.ownedFile) {
          <label class="check"
            ><input
              type="checkbox"
              [checked]="deleteFile()"
              (change)="deleteFile.set($any($event.target).checked)"
            />
            auch die PCAPNG-Datei im App-Datenordner löschen</label
          >
        } @else {
          <p class="dim">Die geöffnete Datei selbst bleibt unverändert.</p>
        }
      </app-confirm-dialog>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      padding: 16px 20px 12px;
      overflow: hidden;
      gap: 10px;
    }
    header {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    header h1 {
      font-size: 18px;
    }
    .grow {
      flex: 1;
    }
    .tabs {
      display: flex;
      gap: 2px;
    }
    .notice {
      border-color: var(--warn);
    }
    .notice p,
    .error {
      margin: 4px 0 0;
    }
    .error {
      color: var(--danger);
    }
    .controls {
      display: grid;
      gap: 8px;
    }
    .row {
      display: flex;
      align-items: end;
      gap: 8px;
      flex-wrap: wrap;
    }
    .row label {
      display: grid;
      gap: 2px;
    }
    .row button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .grow-field {
      flex: 1;
      min-width: 200px;
    }
    .small {
      width: 90px;
    }
    .stats {
      display: flex;
      gap: 20px;
      margin: 0;
    }
    .stats div {
      display: grid;
    }
    .stats dt {
      color: var(--text-dim);
      font-size: 11px;
    }
    .stats dd {
      margin: 0;
      font-weight: 600;
    }
    .stats .path {
      flex: 1;
      min-width: 0;
    }
    .stats .path dd {
      font-weight: normal;
      font-size: 12px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .work {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .table {
      flex: 1;
      min-height: 120px;
    }
    .detail {
      flex: none;
      border: 1px solid var(--border);
      border-radius: var(--radius);
    }
    .check {
      display: flex;
      gap: 6px;
      align-items: center;
    }
  `,
})
export class PacketAnalyzerPage {
  protected readonly store = inject(CaptureStore);
  protected readonly tools = inject(ToolsStore);
  private readonly filterBar = viewChild<DisplayFilterBar>('filterBar');
  private readonly table = viewChild<PacketTable>('table');

  protected readonly icons = {
    play: Play,
    stop: Square,
    open: FolderOpen,
    save: Save,
    trash: Trash2,
    reload: RefreshCw,
  };
  protected readonly views: readonly { id: View; label: string }[] = [
    { id: 'packets', label: 'Pakete' },
    { id: 'stats', label: 'Statistiken' },
    { id: 'tcp', label: 'TCP-Analyse' },
  ];
  protected readonly view = signal<View>('packets');
  protected readonly iface = signal('');
  protected readonly captureFilter = signal('');
  protected readonly maxPackets = signal('');
  protected readonly maxSecs = signal('');
  protected readonly startError = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);
  protected readonly following = signal<number | null>(null);
  protected readonly deleting = signal<number | null>(null);
  protected readonly deleteFile = signal(true);
  protected readonly detailHeight = signal(300);

  protected readonly describe = describeError;
  protected readonly time = formatDateTime;
  protected readonly bytes = formatBytes;
  protected readonly bitrate = formatBitrate;
  protected readonly tshark = computed(() => this.tools.tool('tshark'));
  protected readonly available = computed(() => this.tools.isAvailable('tshark'));

  constructor() {
    // `?capture=4` (dashboard, search) opens that capture
    const route = inject(ActivatedRoute);
    const destroy = inject(DestroyRef);
    void this.store.init().then(() => {
      const sub = route.queryParamMap.subscribe((params) => {
        const capture = Number(params.get('capture'));
        if (Number.isInteger(capture) && capture > 0 && this.store.activeId() !== capture) {
          void this.store.open(capture);
        }
      });
      destroy.onDestroy(() => sub.unsubscribe());
    });
    void this.store.loadInterfaces().then(() => {
      const list = this.store.interfaces()?.interfaces ?? [];
      const first = list.find((i) => i.kind !== 'extcap' && i.kind !== 'loopback') ?? list[0];
      if (first && !this.iface()) this.iface.set(first.name);
    });
  }

  private number(text: string): number | null {
    const n = Number(text);
    return text.trim() && Number.isInteger(n) && n > 0 ? n : null;
  }

  protected async start(): Promise<void> {
    const error = await this.store.start({
      interface: this.iface(),
      captureFilter: this.captureFilter().trim() || null,
      name: null,
      maxPackets: this.number(this.maxPackets()),
      maxDurationSecs: this.number(this.maxSecs()),
      maxFileMb: null,
    });
    this.startError.set(error ? describeError(error) : null);
    if (!error) this.view.set('packets');
  }

  protected applyFilter(filter: string): void {
    this.view.set('packets');
    setTimeout(() => this.filterBar()?.setAndApply(filter));
  }

  protected jump(frame: number): void {
    this.view.set('packets');
    void this.store.selectPacket(frame);
    setTimeout(() => this.table()?.scrollToFrame(frame));
  }

  protected async saveAs(): Promise<void> {
    const path = await this.store.saveAs();
    if (path) this.notice.set(`Gespeichert: ${path}`);
  }

  protected async exportAs(value: string): Promise<void> {
    const [format, scope] = value.split(':') as [CaptureExportFormat, ExportScope];
    if (!format || !scope) return;
    const path = await this.store.exportPackets(format, scope, []);
    if (path) this.notice.set(`Exportiert: ${path}`);
  }

  protected async remove(id: number): Promise<void> {
    this.deleting.set(null);
    await this.store.remove(id, this.deleteFile());
  }
}
