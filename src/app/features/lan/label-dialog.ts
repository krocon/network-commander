import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  COMMENT_MAX,
  DeviceLabel,
  NAME_MAX,
  cleanLabel,
} from '../../core/settings/settings.models';
import { I18n } from '../../core/i18n/i18n.service';

/** What the dialog ends with: the new label (`null` = removed), or nothing when cancelled. */
export interface LabelResult {
  readonly label: DeviceLabel | null;
}

/** A modal dialog for the own name and the comment of a device. */
@Component({
  selector: 'app-label-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dialog aria-labelledby="label-title" (close)="cancel()">
      <form method="dialog" (submit)="save($event, name.value, comment.value)">
        <h2 id="label-title">{{ t().label.title }}</h2>
        <p class="dim">{{ subject() }}</p>
        <label>
          {{ t().label.name }}
          <input
            #name
            type="text"
            spellcheck="false"
            [maxLength]="nameMax"
            [value]="initial()?.name ?? ''"
            [placeholder]="networkName() || t().label.placeholder"
          />
        </label>
        <label>
          {{ t().label.comment }}
          <textarea
            #comment
            rows="4"
            [maxLength]="commentMax"
            [value]="initial()?.comment ?? ''"
          ></textarea>
        </label>
        <div class="buttons">
          <button type="button" class="outline" (click)="remove()">
            {{ t().common.reset }}
          </button>
          <span class="grow"></span>
          <button type="button" class="outline" (click)="cancel()">
            {{ t().common.cancel }}
          </button>
          <button type="submit" class="primary">{{ t().common.save }}</button>
        </div>
      </form>
    </dialog>
  `,
  styles: `
    dialog {
      width: 440px;
      max-width: calc(100vw - 40px);
      padding: 16px 18px;
      color: var(--text);
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 12px 40px rgb(0 0 0 / 40%);
    }
    dialog::backdrop {
      background: rgb(0 0 0 / 45%);
    }
    form {
      display: grid;
      gap: 10px;
    }
    h2 {
      font-size: 16px;
    }
    p {
      margin: 0;
    }
    label {
      display: grid;
      gap: 4px;
    }
    textarea {
      resize: vertical;
    }
    .buttons {
      display: flex;
      gap: 8px;
      margin-top: 4px;
    }
    .grow {
      flex: 1;
    }
  `,
})
export class LabelDialog implements AfterViewInit {
  /** Address and MAC of the device, as a line under the title. */
  readonly subject = input('');
  /** The name the network gave, as a placeholder. */
  readonly networkName = input('');
  readonly initial = input<DeviceLabel | null>(null);
  /** The result, or `null` when cancelled. */
  readonly closed = output<LabelResult | null>();

  protected readonly t = inject(I18n).t;
  protected readonly nameMax = NAME_MAX;
  protected readonly commentMax = COMMENT_MAX;
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private done = false;

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
  }

  protected save(event: Event, name: string, comment: string): void {
    event.preventDefault();
    this.finish({ label: cleanLabel({ name, comment }) });
  }

  protected remove(): void {
    this.finish({ label: null });
  }

  protected cancel(): void {
    this.finish(null);
  }

  private finish(result: LabelResult | null): void {
    if (this.done) return;
    this.done = true;
    this.closed.emit(result);
    const dialog = this.dialog().nativeElement;
    if (dialog.open) dialog.close();
  }
}
