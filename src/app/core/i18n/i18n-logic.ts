/** Pure logic of the language: which one the UI speaks. */

export type Language = 'de' | 'en' | 'fr' | 'es' | 'pl' | 'ru';
/** The setting: `system` follows the language of the operating system. */
export type LanguageSetting = 'system' | Language;

export const LANGUAGES: readonly Language[] = ['de', 'en', 'fr', 'es', 'pl', 'ru'];

/** Every language by its own name (for the choice in the settings). */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  de: 'Deutsch',
  en: 'English',
  fr: 'Français',
  es: 'Español',
  pl: 'Polski',
  ru: 'Русский',
};

export function isLanguage(value: unknown): value is Language {
  return (
    value === 'de' ||
    value === 'en' ||
    value === 'fr' ||
    value === 'es' ||
    value === 'pl' ||
    value === 'ru'
  );
}

/** Matches a BCP-47 / POSIX locale tag to one of the 6 supported languages, else `null`. */
export function matchLanguage(tag: string | null | undefined): Language | null {
  const base = (tag ?? '')
    .trim()
    .toLowerCase()
    .split(/[-_.@]/)[0];
  return isLanguage(base) ? base : null;
}

/** Supported prefix (`de`, `en`, `fr`, `es`, `pl`, `ru`) → that language, else English. */
export function languageOf(tag: string | null | undefined): Language {
  return matchLanguage(tag) ?? 'en';
}

/** The language of the UI: the setting, else the system (backend), else the browser. */
export function resolveLanguage(
  setting: LanguageSetting,
  systemLocale: string | null | undefined,
  browserLocale: string | null | undefined,
): Language {
  if (setting !== 'system') return setting;
  return languageOf(systemLocale ?? browserLocale);
}

/** Plural category (`one` / `few` / `many` / `other`) for `n` in `lang`. */
export function pluralCategory(n: number, lang: Language): Intl.LDMLPluralRule {
  return new Intl.PluralRules(lang).select(Math.abs(Math.trunc(n)));
}
