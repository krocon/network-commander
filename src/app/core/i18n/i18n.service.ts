import { DOCUMENT } from '@angular/common';
import { Injectable, computed, effect, inject } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { SettingsService } from '../settings/settings.service';
import { SystemStore } from '../state/system.store';
import { Language, languageOf, matchLanguage, resolveLanguage } from './i18n-logic';
import { Messages, de } from './messages.de';
import { en } from './messages.en';
import { es } from './messages.es';
import { fr } from './messages.fr';
import { pl } from './messages.pl';
import { ru } from './messages.ru';

const MESSAGES: Readonly<Record<Language, Messages>> = { de, en, fr, es, pl, ru };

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
    const nav = this.document.defaultView?.navigator;
    if (!nav) return null;
    if (Array.isArray(nav.languages)) {
      for (const tag of nav.languages) {
        if (matchLanguage(tag) !== null) return tag;
      }
    }
    return nav.language ?? null;
  }
}
