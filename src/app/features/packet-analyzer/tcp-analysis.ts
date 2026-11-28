import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import { Chart } from '../../shared/chart/chart';
import { DataColumn, DataTable, TableMenuAction, TableMenuItem } from '../../shared/data-table';
import { AnalysisStore } from './analysis.store';
import { CaptureStore } from './capture.store';
import { GraphKind, TcpRow, streamGraph, tcpRows } from './tcp-analysis-logic';

/** All TCP connections with handshake, teardown and problems; a stream's graphs below. */
@Component({
  selector: 'app-tcp-analysis',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Chart, DataTable],
  template: `
    @if (analysis.tcpStreams().loading) {
      <p class="dim" role="status">TCP-Verbindungen werden analysiert …</p>
    } @else if (analysis.tcpStreams().error; as e) {
      <p class="error" role="alert">{{ e }}</p>
    } @else {
      <app-data-table
        class="table"
        label="TCP-Verbindungen"
        [toolbar]="true"
        [rows]="rows()"
        [columns]="columns"
        [menuItems]="menu"
        (rowClicked)="choose($event.streamId)"
        (menuAction)="onMenu($event)"
      />
      @if (stream() !== null) {
        <div class="graphs">
          <div class="bar" role="group" aria-label="Diagramm">
            <strong>Stream {{ stream() }}</strong>
            @for (g of graphs; track g.id) {
              <button
                type="button"
                class="chip"
                [attr.aria-pressed]="graph() === g.id"
                (click)="graph.set(g.id)"
              >
                {{ g.label }}
              </button>
            }
            <span class="grow"></span>
            <button type="button" class="outline" (click)="follow.emit(stream()!)">
              Follow TCP Stream
            </button>
            <button
              type="button"
              class="outline"
              (click)="filter.emit('tcp.stream == ' + stream())"
            >
              Als Filter
            </button>
          </div>
          @if (analysis.tcpGraph().error; as e) {
            <p class="error" role="alert">{{ e }}</p>
          }
          <app-chart
            class="chart"
            [title]="'TCP Stream ' + stream()"
            [spec]="spec()"
            emptyText="Keine Werte für dieses Diagramm."
          />
          @if (problems().length) {
            <p class="dim">
              Auffällige Pakete:
              @for (f of problems(); track f) {
                <button type="button" class="link" (click)="jump.emit(f)">{{ f }}</button>
              }
            </p>
          }
        </div>
      }
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      gap: 8px;
    }
    .table {
      flex: 1;
      min-height: 200px;
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .grow {
      flex: 1;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .chart {
      height: 260px;
    }
    .error {
      color: var(--danger);
    }
    .link {
      color: var(--accent);
    }
  `,
})
export class TcpAnalysis {
  readonly follow = output<number>();
  readonly filter = output<string>();
  readonly jump = output<number>();

  protected readonly analysis = inject(AnalysisStore);
  private readonly store = inject(CaptureStore);
  protected readonly graphs: readonly { id: GraphKind; label: string }[] = [
    { id: 'sequence', label: 'Time-Sequence' },
    { id: 'rtt', label: 'RTT' },
    { id: 'throughput', label: 'Throughput' },
    { id: 'window', label: 'Window' },
  ];
  protected readonly stream = signal<number | null>(null);
  protected readonly graph = signal<GraphKind>('sequence');
  protected readonly rows = computed(() => tcpRows(this.analysis.tcpStreams().value ?? []));
  protected readonly spec = computed(() =>
    streamGraph(this.analysis.tcpGraph().value ?? { streamId: 0, points: [] }, this.graph()),
  );
  protected readonly problems = computed(() =>
    (this.analysis.tcpGraph().value?.points ?? [])
      .filter((p) => p.retransmission || p.dupAck || p.lostSegment)
      .map((p) => p.frame)
      .slice(0, 50),
  );
  protected readonly columns: readonly DataColumn<TcpRow>[] = [
    { property: 'streamId', label: 'Stream', width: 70 },
    { property: 'endpoints', label: 'Verbindung' },
    { property: 'packets', label: 'Pakete', width: 70 },
    { property: 'bytes', label: 'Bytes', width: 80 },
    { property: 'handshake', label: 'Handshake', width: 130 },
    { property: 'teardown', label: 'Ende', width: 60 },
    { property: 'retransmissions', label: 'Retrans.', width: 80 },
    { property: 'dupAcks', label: 'Dup ACK', width: 75 },
    { property: 'lost', label: 'Verloren', width: 75 },
    { property: 'rtt', label: 'RTT', width: 170 },
    { property: 'window', label: 'Window', width: 110, hidden: true },
    { property: 'problems', label: 'Auffälligkeiten', width: 220 },
  ];
  protected readonly menu: readonly TableMenuItem[] = [
    { id: 'follow', label: 'Follow TCP Stream', needsRows: true },
    { id: 'filter', label: 'Als Display-Filter (tcp.stream)', needsRows: true },
  ];

  constructor() {
    effect(() => {
      this.store.activeId();
      untracked(() => {
        this.stream.set(null);
        void this.analysis.loadTcpStreams();
      });
    });
  }

  protected choose(stream: number): void {
    this.stream.set(stream);
    void this.analysis.loadTcpGraph(stream);
  }

  protected onMenu(a: TableMenuAction<TcpRow>): void {
    const r = a.rows[0];
    if (!r) return;
    if (a.id === 'follow') this.follow.emit(r.streamId);
    if (a.id === 'filter') this.filter.emit(`tcp.stream == ${r.streamId}`);
  }
}
