import {
  LANGUAGES,
  LANGUAGE_NAMES,
  Language,
  isLanguage,
  languageOf,
  resolveLanguage,
} from './i18n-logic';
import { Messages, de } from './messages.de';
import { en } from './messages.en';
import { es } from './messages.es';
import { fr } from './messages.fr';
import { pl } from './messages.pl';
import { ru } from './messages.ru';

const CATALOGS: Readonly<Record<Language, Messages>> = { de, en, fr, es, pl, ru };

describe('language', () => {
  it('recognises all six supported language prefixes and falls back to English', () => {
    for (const tag of ['de', 'de-DE', 'de_AT', 'DE-ch', ' de-DE.UTF-8 ']) {
      expect(languageOf(tag), tag).toBe('de');
    }
    for (const tag of ['en', 'en-US', 'en_GB']) expect(languageOf(tag), tag).toBe('en');
    for (const tag of ['fr', 'fr-FR', 'fr_CA', 'FR-be']) expect(languageOf(tag), tag).toBe('fr');
    for (const tag of ['es', 'es-ES', 'es_MX', 'ES-419']) expect(languageOf(tag), tag).toBe('es');
    for (const tag of ['pl', 'pl-PL', 'PL_pl']) expect(languageOf(tag), tag).toBe('pl');
    for (const tag of ['ru', 'ru-RU', 'RU_ru']) expect(languageOf(tag), tag).toBe('ru');
    for (const tag of ['ja-JP', 'zh-CN', 'dex', 'frx', '', null, undefined]) {
      expect(languageOf(tag), String(tag)).toBe('en');
    }
  });

  it('validates language codes and exposes native names for every supported language', () => {
    for (const lang of LANGUAGES) {
      expect(isLanguage(lang)).toBe(true);
      expect(LANGUAGE_NAMES[lang].trim().length).toBeGreaterThan(0);
    }
    for (const invalid of ['system', 'ja', '', null, undefined, 42]) {
      expect(isLanguage(invalid)).toBe(false);
    }
  });

  it('follows the setting, else the system, else the browser', () => {
    for (const lang of LANGUAGES) {
      expect(resolveLanguage(lang, 'ja-JP', 'ja-JP')).toBe(lang);
    }
    expect(resolveLanguage('system', 'en-GB', 'de-DE')).toBe('en');
    expect(resolveLanguage('system', 'de-DE', 'en-US')).toBe('de');
    expect(resolveLanguage('system', 'fr-FR', 'en-US')).toBe('fr');
    expect(resolveLanguage('system', 'es-MX', 'en-US')).toBe('es');
    expect(resolveLanguage('system', 'pl-PL', 'en-US')).toBe('pl');
    expect(resolveLanguage('system', 'ru-RU', 'en-US')).toBe('ru');
    expect(resolveLanguage('system', null, 'pl-PL')).toBe('pl');
    expect(resolveLanguage('system', null, 'ja-JP')).toBe('en');
  });

  it('has complete, non-empty message catalogs with matching function arity across all six languages', () => {
    const sampleArgs = (fn: (...args: never[]) => unknown, count: number): unknown[] => {
      const args: unknown[] = [];
      for (let i = 0; i < fn.length; i += 1) {
        args.push(i === 0 ? count : i === 1 ? '10' : 'sample');
      }
      return args;
    };

    const verifyTree = (ref: unknown, target: unknown, lang: Language, path: string): void => {
      if (typeof ref === 'string') {
        expect(typeof target, `${lang}.${path}`).toBe('string');
        expect((target as string).trim().length, `${lang}.${path} non-empty`).toBeGreaterThan(0);
        return;
      }
      if (typeof ref === 'function') {
        expect(typeof target, `${lang}.${path}`).toBe('function');
        const refFn = ref as (...args: unknown[]) => string;
        const targetFn = target as (...args: unknown[]) => string;
        expect(targetFn.length, `${lang}.${path} arity`).toBe(refFn.length);
        for (const n of [0, 1, 2, 5, 21]) {
          const out = targetFn(...sampleArgs(targetFn as (...args: never[]) => unknown, n));
          expect(typeof out, `${lang}.${path}(${n})`).toBe('string');
          expect(out.trim().length, `${lang}.${path}(${n}) non-empty`).toBeGreaterThan(0);
        }
        return;
      }
      expect(typeof target, `${lang}.${path}`).toBe('object');
      expect(target, `${lang}.${path}`).not.toBeNull();
      const refObj = ref as Record<string, unknown>;
      const targetObj = target as Record<string, unknown>;
      expect(Object.keys(targetObj).sort(), `${lang}.${path} keys`).toEqual(
        Object.keys(refObj).sort(),
      );
      for (const key of Object.keys(refObj)) {
        verifyTree(refObj[key], targetObj[key], lang, path ? `${path}.${key}` : key);
      }
    };

    for (const lang of LANGUAGES) {
      verifyTree(de, CATALOGS[lang], lang, '');
    }
  });
});
