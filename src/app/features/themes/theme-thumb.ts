import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { DARK, LIGHT } from '../../core/theme/builtin-themes';
import { Theme } from '../../core/theme/theme.models';
import { thumbStyle } from './theme-picker-logic';

/**
 * A small picture of a colour scheme, drawn from its own tokens without image files: the sidebar
 * with the active entry, the toolbar, two cards with a chart line each, table rows with the three
 * states and a selected row, the status line.
 */
@Component({
  selector: 'app-theme-thumb',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true', '[style]': 'vars()' },
  template: `
    <div class="side"><i class="on"></i><i></i><i></i><i></i></div>
    <div class="main">
      <div class="bar"><span class="w40"></span><i class="dot"></i></div>
      <div class="cards">
        <div class="tile"><span class="line c1"></span></div>
        <div class="tile"><span class="line c2"></span></div>
      </div>
      <div class="row"><i class="ok"></i><span class="w55"></span></div>
      <div class="row selected"><i class="warn"></i><span class="w40"></span></div>
      <div class="row"><i class="danger"></i><span class="w60 dim"></span></div>
      <div class="bar status"><span class="w30 dim"></span></div>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: 16px 1fr;
      overflow: hidden;
      height: 74px;
      border: 1px solid var(--thumb-border);
      border-radius: 4px;
      background: var(--thumb-bg-app);
    }
    .side {
      display: grid;
      align-content: start;
      gap: 3px;
      padding: 5px 3px;
      background: var(--thumb-bg-panel);
      border-right: 1px solid var(--thumb-border);
    }
    .side i {
      height: 4px;
      border-radius: 2px;
      background: var(--thumb-text-dim);
      opacity: 0.6;
    }
    .side i.on {
      background: var(--thumb-accent);
      opacity: 1;
    }
    .main {
      display: grid;
      grid-template-rows: 9px 1fr 9px 9px 9px 8px;
      min-width: 0;
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 4px;
      background: var(--thumb-bg-panel);
      border-bottom: 1px solid var(--thumb-border);
    }
    .status {
      border-bottom: 0;
      border-top: 1px solid var(--thumb-border);
    }
    .dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--thumb-accent);
    }
    .cards {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 3px;
      padding: 3px 4px;
    }
    .tile {
      display: flex;
      align-items: flex-end;
      padding: 2px;
      background: var(--thumb-bg-raised);
      border: 1px solid var(--thumb-border);
      border-radius: 2px;
    }
    .line {
      width: 100%;
      height: 2px;
      border-radius: 1px;
    }
    .c1 {
      background: var(--thumb-chart-1);
    }
    .c2 {
      background: var(--thumb-chart-2);
    }
    .row {
      display: flex;
      align-items: center;
      gap: 3px;
      padding: 0 4px;
    }
    .row.selected {
      background: var(--thumb-row-selected);
    }
    .row i {
      width: 4px;
      height: 4px;
      border-radius: 50%;
    }
    .ok {
      background: var(--thumb-ok);
    }
    .warn {
      background: var(--thumb-warn);
    }
    .danger {
      background: var(--thumb-danger);
    }
    span {
      height: 2px;
      border-radius: 1px;
      background: var(--thumb-text);
    }
    span.dim {
      background: var(--thumb-text-dim);
    }
    .w30 {
      width: 30%;
    }
    .w40 {
      width: 40%;
    }
    .w55 {
      width: 55%;
    }
    .w60 {
      width: 60%;
    }
  `,
})
export class ThemeThumb {
  readonly theme = input.required<Pick<Theme, 'tokens' | 'dark'>>();
  protected readonly vars = computed(() => thumbStyle(this.theme(), LIGHT, DARK));
}
