/**
 * Pure logic of `app-chart`: a small chart description (what the app needs) turned into an ECharts
 * option in the colours of the scheme. Pages describe data, never colours.
 */

export type ChartKind = 'line' | 'area' | 'bar' | 'pie' | 'scatter';

export interface ChartSeries {
  readonly name: string;
  /** `[x, y]` pairs (time or value axis) or plain values (category axis, pie). */
  readonly data: readonly (readonly [number, number | null])[] | readonly (number | null)[];
  readonly kind?: ChartKind;
  /** 0 = left axis, 1 = right axis. */
  readonly axis?: 0 | 1;
  /** 1–8: `--chart-N`; default by position. */
  readonly color?: number;
  /** Draw as steps (counts per interval). */
  readonly step?: boolean;
  readonly dashed?: boolean;
}

export interface ChartAxis {
  readonly name?: string;
  /** Formats a value for ticks and tooltips. */
  readonly format?: (value: number) => string;
  readonly min?: number;
  readonly max?: number;
}

export interface ChartSpec {
  readonly kind: ChartKind;
  /** `time`: x is milliseconds since the epoch; `value`: numbers; `category`: `categories`. */
  readonly x: 'time' | 'value' | 'category';
  readonly xFormat?: (value: number) => string;
  readonly categories?: readonly string[];
  readonly series: readonly ChartSeries[];
  readonly axes?: readonly [ChartAxis] | readonly [ChartAxis, ChartAxis];
  /** Zoom with the mouse wheel and a slider (time ranges). */
  readonly zoom?: boolean;
  /** Stack bars or areas. */
  readonly stacked?: boolean;
  /** Turn off animation (live data). */
  readonly live?: boolean;
}

/** The colours of the scheme a chart needs, read from CSS variables. */
export interface ChartTheme {
  readonly series: readonly string[];
  readonly text: string;
  readonly textDim: string;
  readonly grid: string;
  readonly border: string;
  readonly background: string;
  readonly font: string;
}

const TOKENS = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'chart-7',
  'chart-8',
];

/** Reads the theme from computed styles (`getComputedStyle(document.documentElement)`). */
export function readTheme(style: Pick<CSSStyleDeclaration, 'getPropertyValue'>): ChartTheme {
  const v = (name: string, fallback: string) =>
    style.getPropertyValue(`--${name}`).trim() || fallback;
  return {
    series: TOKENS.map((t, i) =>
      v(
        t,
        ['#5aa2f7', '#f0a94b', '#4cc38a', '#d98ee0', '#e5d35a', '#4fc9c9', '#f07f7f', '#a7b3ff'][i],
      ),
    ),
    text: v('text', '#d7dce3'),
    textDim: v('text-dim', '#98a2b0'),
    grid: v('chart-grid', '#2e343f'),
    border: v('border', '#2e343f'),
    background: v('bg-raised', '#252a33'),
    font: v('font-ui', 'system-ui, sans-serif'),
  };
}

function colorOf(theme: ChartTheme, s: ChartSeries, index: number): string {
  const n = (s.color ?? index + 1) - 1;
  return theme.series[((n % theme.series.length) + theme.series.length) % theme.series.length];
}

type Obj = Record<string, unknown>;

/** The ECharts option of a spec. */
export function buildOption(spec: ChartSpec, theme: ChartTheme): Obj {
  const textStyle = { color: theme.textDim, fontFamily: theme.font, fontSize: 11 };
  const tooltip: Obj = {
    trigger: spec.kind === 'pie' ? 'item' : 'axis',
    backgroundColor: theme.background,
    borderColor: theme.border,
    textStyle: { color: theme.text, fontFamily: theme.font, fontSize: 12 },
    confine: true,
  };
  const legend: Obj = {
    show: spec.series.length > 1 || spec.kind === 'pie',
    top: 0,
    textStyle,
    inactiveColor: theme.grid,
  };
  if (spec.kind === 'pie') {
    const s = spec.series[0];
    const data = (s?.data ?? []).map((value, i) => ({
      name: spec.categories?.[i] ?? String(i),
      value: Array.isArray(value) ? value[1] : value,
      itemStyle: { color: theme.series[i % theme.series.length] },
    }));
    return {
      animation: !spec.live,
      textStyle,
      tooltip,
      legend: { ...legend, type: 'scroll', orient: 'vertical', right: 0, top: 'middle' },
      series: [
        {
          type: 'pie',
          name: s?.name ?? '',
          radius: ['45%', '72%'],
          center: ['35%', '50%'],
          label: { show: false },
          itemStyle: { borderColor: theme.background, borderWidth: 1 },
          data,
        },
      ],
    };
  }
  const axes = spec.axes ?? [{}];
  const yAxis = axes.map((a, i) => ({
    type: 'value',
    name: a.name,
    nameTextStyle: textStyle,
    position: i === 0 ? 'left' : 'right',
    min: a.min,
    max: a.max,
    axisLabel: { ...textStyle, formatter: a.format },
    axisLine: { show: false },
    splitLine: { show: i === 0, lineStyle: { color: theme.grid } },
  }));
  const xAxis: Obj = {
    type: spec.x,
    data: spec.x === 'category' ? [...(spec.categories ?? [])] : undefined,
    axisLabel: { ...textStyle, formatter: spec.xFormat, hideOverlap: true },
    axisLine: { lineStyle: { color: theme.border } },
    axisTick: { lineStyle: { color: theme.border } },
    splitLine: { show: false },
  };
  const series = spec.series.map((s, i) => {
    const kind = s.kind ?? spec.kind;
    const color = colorOf(theme, s, i);
    const line = kind === 'line' || kind === 'area';
    return {
      type: line ? 'line' : kind,
      name: s.name,
      yAxisIndex: s.axis ?? 0,
      data: s.data,
      color,
      showSymbol: false,
      symbolSize: kind === 'scatter' ? 6 : 4,
      step: s.step ? 'end' : undefined,
      connectNulls: false,
      stack: spec.stacked ? 'total' : undefined,
      lineStyle: line ? { width: 1.5, type: s.dashed ? 'dashed' : 'solid' } : undefined,
      areaStyle: kind === 'area' ? { opacity: 0.18 } : undefined,
      barMaxWidth: 28,
      emphasis: { focus: 'series' },
      sampling: line ? 'lttb' : undefined,
    };
  });
  const zoom = spec.zoom
    ? [
        { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
        {
          type: 'slider',
          xAxisIndex: 0,
          height: 18,
          bottom: 4,
          borderColor: theme.border,
          textStyle,
          fillerColor: 'rgba(127,127,127,0.15)',
          dataBackground: { lineStyle: { color: theme.grid }, areaStyle: { color: theme.grid } },
        },
      ]
    : [];
  return {
    animation: !spec.live,
    textStyle,
    tooltip,
    legend,
    grid: {
      left: 8,
      right: axes.length > 1 ? 8 : 16,
      top: legend['show'] ? 28 : 12,
      bottom: spec.zoom ? 34 : 8,
      containLabel: true,
    },
    xAxis,
    yAxis,
    dataZoom: zoom,
    series,
  };
}

/** A sentence about the data for screen readers: series with their last and largest value. */
export function describeChart(spec: ChartSpec, title: string): string {
  const parts = spec.series.map((s) => {
    const values = (s.data as readonly unknown[])
      .map((d) => (Array.isArray(d) ? d[1] : d))
      .filter((v): v is number => typeof v === 'number');
    if (values.length === 0) return `${s.name}: keine Werte`;
    const format = spec.axes?.[s.axis ?? 0]?.format ?? ((v: number) => String(v));
    return `${s.name}: ${values.length} Werte, zuletzt ${format(values[values.length - 1])}, höchstens ${format(Math.max(...values))}`;
  });
  return `${title}. ${parts.join('; ')}`;
}
