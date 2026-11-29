import { languageOf, resolveLanguage } from './i18n-logic';

describe('language', () => {
  it('takes German for German tags and English for everything else', () => {
    for (const tag of ['de', 'de-DE', 'de_AT', 'DE-ch']) expect(languageOf(tag), tag).toBe('de');
    for (const tag of ['en', 'en-US', 'fr-FR', 'dex', '', null, undefined]) {
      expect(languageOf(tag), String(tag)).toBe('en');
    }
  });

  it('follows the setting, else the system, else the browser', () => {
    expect(resolveLanguage('de', 'en-US', 'en-US')).toBe('de');
    expect(resolveLanguage('en', 'de-DE', 'de-DE')).toBe('en');
    expect(resolveLanguage('system', 'en-GB', 'de-DE')).toBe('en');
    expect(resolveLanguage('system', 'de-DE', 'en-US')).toBe('de');
    expect(resolveLanguage('system', null, 'de-AT')).toBe('de');
  });
});
