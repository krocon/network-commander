/** Pure logic of the language: which one the UI speaks. */

export type Language = 'de' | 'en';
/** The setting: `system` follows the language of the operating system. */
export type LanguageSetting = 'system' | Language;

/** Every language by its own name (for the choice in the settings). */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  de: 'Deutsch',
  en: 'English',
};

/** `de`, `de-DE`, `de_AT` … are German, everything else English (the language most read). */
export function languageOf(tag: string | null | undefined): Language {
  return /^de(?:[-_]|$)/i.test((tag ?? '').trim()) ? 'de' : 'en';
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
