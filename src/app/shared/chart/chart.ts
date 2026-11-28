import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ThemeService } from '../../core/theme/theme.service';
import { ChartSpec, buildOption, describeChart, readTheme } from './chart-logic';

/** The part of an ECharts instance the component uses. */
interface ChartInstance {
  setOption(option: object, opts?: object): void;
  resize(): void;
  dispose(): void;
  on(event: string, handler: (params: unknown) => void): void;
  getOption(): { dataZoom?: { startValue?: number; endValue?: number }[] };
}

/** A zoomed range of the x axis (time or value). */
export interface ChartRange {
  readonly start: number;
  readonly end: number;
}

/**
 * A chart on Apache ECharts (canvas), loaded lazily on first use. It takes a `ChartSpec` (data and
 * formats, no colours), draws it in the colours of the scheme and redraws on a scheme change and
 * on resize. For screen readers the element is an image whose label names the series and values.
 */
@Component({
  selector: 'app-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'img', '[attr.aria-label]': 'description()' },
  template: `
    <div #canvas class="canvas"></div>
    @if (failed()) {
      <p class="dim">Das Diagramm konnte nicht geladen werden.</p>
    } @else if (empty()) {
      <p class="dim empty">{{ emptyText() }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
      position: relative;
      min-height: 120px;
    }
    .canvas {
      position: absolute;
      inset: 0;
    }
    p {
      position: absolute;
      inset: 0;
      margin: 0;
      display: grid;
      place-items: center;
      pointer-events: none;
    }
  `,
})
export class Chart {
  readonly spec = input.required<ChartSpec>();
  /** What the chart shows, for screen readers. */
  readonly title = input('Diagramm');
  readonly emptyText = input('Noch keine Messwerte.');
  /** The user zoomed the x axis (with `spec.zoom`). */
  readonly zoomed = output<ChartRange>();

  private readonly theme = inject(ThemeService);
  private readonly canvas = viewChild.required<ElementRef<HTMLElement>>('canvas');
  private readonly instance = signal<ChartInstance | null>(null);
  protected readonly failed = signal(false);
  protected readonly empty = computed(() =>
    this.spec().series.every((s) => (s.data as readonly unknown[]).length === 0),
  );
  protected readonly description = computed(() => describeChart(this.spec(), this.title()));

  constructor() {
    const destroy = inject(DestroyRef);
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let observer: ResizeObserver | null = null;
    let disposed = false;
    destroy.onDestroy(() => {
      disposed = true;
      observer?.disconnect();
      this.instance()?.dispose();
    });

    // load ECharts once the element is there
    effect(() => {
      const element = this.canvas().nativeElement;
      if (this.instance() || this.failed()) return;
      import('./echarts-setup')
        .then(({ echarts }) => {
          if (disposed) return;
          const chart = echarts.init(element, undefined, {
            renderer: 'canvas',
          }) as unknown as ChartInstance;
          chart.on('datazoom', () => {
            const zoom = chart.getOption().dataZoom?.[0];
            if (zoom?.startValue !== undefined && zoom.endValue !== undefined) {
              this.zoomed.emit({ start: zoom.startValue, end: zoom.endValue });
            }
          });
          if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(() => chart.resize());
            observer.observe(host);
          }
          this.instance.set(chart);
        })
        .catch((e) => {
          console.warn('chart could not be loaded', e);
          this.failed.set(true);
        });
    });

    // draw: on new data and on a new scheme (the CSS variables are read again)
    effect(() => {
      const chart = this.instance();
      const spec = this.spec();
      this.theme.applied();
      if (!chart) return;
      const theme = readTheme(getComputedStyle(document.documentElement));
      chart.setOption(buildOption(spec, theme), { notMerge: true, lazyUpdate: true });
    });
  }
}
