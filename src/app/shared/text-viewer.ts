import {
  CUSTOM_ELEMENTS_SCHEMA,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injectable,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { ThemeService } from '../core/theme/theme.service';

/** What the viewer uses of `<editlicious-editor>` (see the package's `editlicious-editor.d.ts`). */
interface EditorElement extends HTMLElement {
  setValue(text: string): Promise<void>;
  goTo(line: number, ch?: number): Promise<void>;
}

/**
 * Loads the `editlicious-editor` web component once, at run time: its files (element, worker,
 * WebAssembly engine) are copied to `/editlicious/` as they are (`angular.json`), because they find
 * each other relative to the element's file. Tests replace this service.
 */
@Injectable({ providedIn: 'root' })
export class EditorLoader {
  private loading: Promise<void> | null = null;

  load(): Promise<void> {
    this.loading ??= (async () => {
      const url = new URL('editlicious/editlicious-editor.js', document.baseURI).href;
      await import(/* @vite-ignore */ url);
      await customElements.whenDefined('editlicious-editor');
    })();
    return this.loading;
  }
}

/**
 * A read-only text view on editlicious (output of a process, later raw scan results and scripts):
 * search, selection, copy, millions of lines. Colours come from the app's scheme. Until the editor
 * is loaded, and if it cannot be, the text is shown plainly.
 */
@Component({
  selector: 'app-text-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
    @if (ready()) {
      <editlicious-editor
        #editor
        readonly
        scheme="none"
        ui-language="de"
        font-size="12"
        [attr.color-scheme]="dark() ? 'dark' : 'light'"
        [attr.language]="language()"
        [attr.aria-label]="label()"
      ></editlicious-editor>
    } @else {
      <pre tabindex="0" [attr.aria-label]="label()">{{ text() }}</pre>
    }
  `,
  styles: `
    :host {
      display: block;
      min-height: 0;
      overflow: hidden;
      background: var(--bg-app);
    }
    pre {
      height: 100%;
      margin: 0;
      padding: 8px 10px;
      overflow: auto;
      font: 12px/1.45 var(--font-mono);
      white-space: pre;
    }
    editlicious-editor {
      height: 100%;
      --ed-bg: var(--bg-app);
      --ed-text: var(--text);
      --ed-gutter-bg: var(--bg-app);
      --ed-gutter-text: var(--text-dim);
      --ed-gutter-text-active: var(--text);
      --ed-caret: var(--accent);
      --ed-selection: var(--row-selected);
      --ed-selection-inactive: var(--bg-hover);
      --ed-current-line: var(--bg-panel);
      --color-accent: var(--accent);
      --color-error: var(--danger);
      --color-warning: var(--warn);
      --color-text-muted: var(--text-dim);
    }
  `,
})
export class TextViewer {
  readonly text = input.required<string>();
  readonly language = input<string | null>(null);
  readonly label = input('Text');
  /** Keep the end in view when the text grows (live output). */
  readonly follow = input(false);

  private readonly theme = inject(ThemeService);
  private readonly editor = viewChild<ElementRef<EditorElement>>('editor');
  protected readonly ready = signal(false);
  protected readonly dark = computed(() => this.theme.applied()?.dark ?? true);

  constructor() {
    inject(EditorLoader)
      .load()
      .then(() => this.ready.set(true))
      .catch((e) => console.warn('editlicious-editor could not be loaded', e));

    let shown: string | null = null;
    effect(() => {
      const element = this.editor()?.nativeElement;
      const text = this.text();
      const follow = this.follow();
      if (!element || text === shown) return;
      shown = text;
      void element
        .setValue(text)
        .then(() => (follow ? element.goTo(text.split('\n').length, 1) : undefined))
        .catch(() => undefined);
    });
  }
}
