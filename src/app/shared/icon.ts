import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  input,
} from '@angular/core';
import { IconNode, createElement } from 'lucide';

/**
 * A Lucide icon as inline SVG: `<app-icon [icon]="Radar" />`. Icons are imported one by one where
 * they are used, so only those end up in the bundle. Decorative: the label belongs to the button.
 */
@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
  template: '',
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      vertical-align: middle;
    }
  `,
})
export class Icon {
  readonly icon = input.required<IconNode>();
  readonly size = input(16);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect(() => {
      const size = String(this.size());
      host.replaceChildren(
        createElement(this.icon(), { width: size, height: size, 'stroke-width': 1.75 }),
      );
    });
  }
}
