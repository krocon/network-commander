import { ChartSpec, ChartTheme, buildOption } from './chart-logic';

/**
 * The paper palette of reports: a PDF is printed on white, whatever scheme the app shows (a dark
 * chart on white paper would be unreadable). Like the PDF colours in Rust (`export_service`), these
 * are fixed on purpose and not theme tokens.
 */
export const PRINT_THEME: ChartTheme = {
  series: ['#1f5fae', '#c4621b', '#2e8a57', '#8a3fa0', '#a8870f', '#1d8a8a', '#c0392b', '#4b55c4'],
  text: '#1f242b',
  textDim: '#5b6470',
  grid: '#d9dee5',
  border: '#c9cfd6',
  background: '#ffffff',
  font: 'system-ui, sans-serif',
};

/** Draws `spec` off screen in the paper palette and answers a PNG data URL (for PDF reports). */
export async function renderChartPng(spec: ChartSpec, width = 1200, height = 480): Promise<string> {
  const { echarts } = await import('./echarts-setup');
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-20000px';
  host.style.top = '0';
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  document.body.appendChild(host);
  try {
    const chart = echarts.init(host, undefined, { renderer: 'canvas', width, height });
    chart.setOption({
      ...buildOption({ ...spec, live: true, zoom: false }, PRINT_THEME),
      animation: false,
    });
    const url = chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' });
    chart.dispose();
    return url;
  } finally {
    host.remove();
  }
}
