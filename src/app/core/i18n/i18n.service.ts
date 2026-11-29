import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { SettingsService } from '../settings/settings.service';
import { SystemStore } from '../state/system.store';
import { Language, languageOf, resolveLanguage } from './i18n-logic';
import { Messages, de } from './messages.de';
import { en } from './messages.en';

const MESSAGES: Readonly<Record<Language, Messages>> = { de, en };

/**
 * The language of the app: the setting, or the language of the operating system. `t()` holds
 * every text of the UI; the backend gets the language too, for its messages and hints.
 */
@Injectable({ providedIn: 'root' })
export class I18n {
  private readonly api = inject(BackendApi);
  private readonly settings = inject(SettingsService);
  private readonly system = inject(SystemStore);
  private readonly document = inject(DOCUMENT);

  /** The language of the operating system. */
  readonly systemLanguage = computed(() =>
    languageOf(this.system.info()?.locale ?? this.browserLocale()),
  );
  readonly language = computed<Language>(() =>
    resolveLanguage(
      this.settings.settings().language,
      this.system.info()?.locale,
      this.browserLocale(),
    ),
  );
  readonly t = computed<Messages>(() => MESSAGES[this.language()]);

  private sentLanguage: Language | null = null;
  private sending: Promise<void> = Promise.resolve();

  constructor() {
    // the language of the system comes with the system info
    void this.system.init();
    effect(() => {
      const language = this.language();
      this.document.documentElement.lang = language;
      void this.synced();
    });
  }

  /** Tells the backend the language (once per change); resolves when it knows it. */
  synced(): Promise<void> {
    const language = this.language();
    if (language !== this.sentLanguage && this.api.available) {
      this.sentLanguage = language;
      this.sending = this.sending.then(() => this.api.setLanguage(language)).catch(() => undefined);
    }
    return this.sending;
  }

  private browserLocale(): string | null {
    return this.document.defaultView?.navigator.language ?? null;
  }
}
