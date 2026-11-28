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
import { X } from 'lucide';
import { BackendApi } from '../../core/api/backend-api';
import { Icon } from '../../shared/icon';
import { saveText } from '../../shared/export';
import { TextViewer } from '../../shared/text-viewer';
import { AnalysisStore } from './analysis.store';
import { StreamDirection, StreamMode, streamText } from './tcp-analysis-logic';

/** Follow TCP Stream: the reassembled conversation in ASCII, hex or raw, by direction. */
@Component({
  selector: 'app-tcp-stream-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, TextViewer],
  template: `
    <div
      class="backdrop"
      tabindex="-1"
      (click)="closed.emit()"
      (keydown.escape)="closed.emit()"
    ></div>
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stream-title"
      tabindex="-1"
      (keydown.escape)="closed.emit()"
    >
      <header>
        <h2 id="stream-title">Follow TCP Stream {{ stream() }}</h2>
        @if (analysis.followed().value; as s) {
          <span class="dim"
            >{{ s.client }} ⇄ {{ s.server }} · Client {{ s.clientBytes }} B, Server
            {{ s.serverBytes }} B</span
          >
        }
        <span class="grow"></span>
        <button type="button" aria-label="Schließen" (click)="closed.emit()">
          <app-icon [icon]="close" [size]="14" />
        </button>
      </header>
      <div class="bar">
        <div role="group" aria-label="Richtung">
          @for (d of directions; track d.id) {
            <button
              type="button"
              class="chip"
              [attr.aria-pressed]="direction() === d.id"
              (click)="direction.set(d.id)"
            >
              {{ d.label }}
            </button>
          }
        </div>
        <div role="group" aria-label="Darstellung">
          @for (m of modes; track m.id) {
            <button
              type="button"
              class="chip"
              [attr.aria-pressed]="mode() === m.id"
              (click)="mode.set(m.id)"
            >
              {{ m.label }}
            </button>
          }
        </div>
        <span class="grow"></span>
        <button
          type="button"
          class="outline"
          (click)="filter.emit('tcp.stream == ' + stream()); closed.emit()"
        >
          Als Filter anwenden
        </button>
        <button
          type="button"
          class="outline"
          [disabled]="!analysis.followed().value"
          (click)="save()"
        >
          Speichern …
        </button>
      </div>
      @if (analysis.followed().loading) {
        <p class="dim pad" role="status">Stream wird zusammengesetzt …</p>
      } @else if (analysis.followed().error; as e) {
        <p class="error pad" role="alert">{{ e }}</p>
      } @else {
        @if (analysis.followed().value?.truncated) {
          <p class="dim pad">
            Gekürzt auf 4 MiB; der vollständige Stream lässt sich als PCAPNG exportieren.
          </p>
        }
        <app-text-viewer
          class="viewer"
          label="Inhalt des TCP-Streams (Suche mit Strg/⌘+F)"
          [text]="text()"
        />
      }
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
      inset: 6vh 6vw;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    header,
    .bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 14px;
      flex-wrap: wrap;
    }
    header h2 {
      font-size: 15px;
    }
    .grow {
      flex: 1;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1px 9px;
    }
    .pad {
      padding: 0 14px;
    }
    .error {
      color: var(--danger);
    }
    .viewer {
      flex: 1;
      margin: 0 14px 14px;
      border: 1px solid var(--border);
    }
  `,
})
export class TcpStreamDialog implements OnDestroy {
  readonly stream = input.required<number>();
  readonly closed = output<void>();
  readonly filter = output<string>();

  protected readonly analysis = inject(AnalysisStore);
  private readonly api = inject(BackendApi);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly before = document.activeElement as HTMLElement | null;
  protected readonly close = X;
  protected readonly mode = signal<StreamMode>('ascii');
  protected readonly direction = signal<StreamDirection>('both');
  protected readonly modes: readonly { id: StreamMode; label: string }[] = [
    { id: 'ascii', label: 'ASCII' },
    { id: 'hex', label: 'Hex-Dump' },
    { id: 'raw', label: 'Raw' },
  ];
  protected readonly directions: readonly { id: StreamDirection; label: string }[] = [
    { id: 'both', label: 'Alle' },
    { id: 'client', label: 'Client → Server' },
    { id: 'server', label: 'Server → Client' },
  ];
  protected readonly text = computed(() =>
    streamText(this.analysis.followed().value?.chunks ?? [], this.mode(), this.direction()),
  );

  constructor() {
    afterNextRender(() => {
      void this.analysis.follow(this.stream());
      this.host.querySelector<HTMLElement>('.dialog')?.focus();
    });
  }

  ngOnDestroy(): void {
    if (this.before?.isConnected) setTimeout(() => this.before?.focus());
  }

  protected async save(): Promise<void> {
    const ext = this.mode() === 'raw' ? 'hex' : 'txt';
    await saveText(this.api, `tcp-stream-${this.stream()}.${ext}`, this.text());
  }
}
