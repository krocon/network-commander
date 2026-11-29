import { describe, expect, it } from 'vitest';
import { de } from '../../core/i18n/messages.de';
import { en } from '../../core/i18n/messages.en';
import {
  SETTINGS_SECTIONS,
  SettingsFacts,
  hitsPerSection,
  matchingItems,
  moveSection,
  normalize,
  sectionTitle,
  settingsItems,
  startsWord,
} from './settings-logic';

const facts: SettingsFacts = {
  columns: [
    { property: 'ipv4', label: 'IPv4-Adresse' },
    { property: 'vendor', label: 'Hersteller' },
  ],
  shortcuts: [
    { id: 'SCAN_START', label: 'Netzwerk scannen', key: '⌘R' },
    { id: 'OPEN_SEARCH', label: 'Suchen', key: '⌘F' },
  ],
  learned: [22, 8006],
  languages: ['Wie das System (Deutsch)', 'Deutsch', 'English'],
  schemeName: 'Solarized Light',
  installation: ['0.1.0', 'macos', 'aarch64', '/Users/x/settings.json'],
};

const items = settingsItems(de, facts);
const ids = (query: string) => [...(matchingItems(items, query) ?? [])];

describe('settings logic', () => {
  it('gives every section a title in both languages', () => {
    for (const section of SETTINGS_SECTIONS) {
      expect(sectionTitle(section, de)).not.toBe('');
      expect(sectionTitle(section, en)).not.toBe('');
    }
  });

  it('has entries for every section, one per column and shortcut', () => {
    expect(new Set(items.map((i) => i.section))).toEqual(new Set(SETTINGS_SECTIONS));
    expect(items.map((i) => i.id)).toContain('column:vendor');
    expect(items.map((i) => i.id)).toContain('shortcut:OPEN_SEARCH');
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it('shows everything for an empty query', () => {
    expect(matchingItems(items, '')).toBeNull();
    expect(matchingItems(items, '   ')).toBeNull();
  });

  it('needs every word, ignores case and accents', () => {
    expect(ids('hersteller')).toEqual(['column:vendor']);
    expect(ids('HERSTELLER spalten')).toEqual(['column:vendor']);
    expect(ids('hersteller ports')).toEqual([]);
    expect(normalize('Geräte ÄÖÜ')).toBe('gerate aou');
    expect(ids('sprache')).toEqual(['language']);
  });

  it('matches from the start of a word only', () => {
    expect(startsWord('export the list', 'port')).toBe(false);
    expect(startsWord('tcp-ports', 'port')).toBe(true);
    expect(startsWord('export, ports', 'port')).toBe(true);
    expect(ids('steller')).toEqual([]);
    expect(ids('herst')).toEqual(['column:vendor']);
  });

  it('finds values: learned ports, scheme name, shortcut keys, paths', () => {
    expect(ids('8006')).toEqual(['learned']);
    expect(ids('solarized')).toEqual(['colorScheme']);
    expect(ids('⌘f')).toEqual(['shortcut:OPEN_SEARCH']);
    expect(ids('settings.json')).toEqual(['installation']);
  });

  it('a section title finds all of its entries', () => {
    const hits = matchingItems(items, 'Tastenkürzel')!;
    expect(hitsPerSection(items, hits)).toEqual(new Map([['shortcuts', 2]]));
  });

  it('counts the hits per section', () => {
    const hits = matchingItems(items, 'scan')!;
    const counts = hitsPerSection(items, hits);
    expect(counts.get('scan')).toBe(4);
    expect(counts.get('shortcuts')).toBe(1);
    expect(counts.has('appearance')).toBe(false);
  });

  it('moves between sections and stays at the ends', () => {
    expect(moveSection(SETTINGS_SECTIONS, 'scan', 1)).toBe('columns');
    expect(moveSection(SETTINGS_SECTIONS, 'scan', -1)).toBe('scan');
    expect(moveSection(SETTINGS_SECTIONS, 'installation', 1)).toBe('installation');
    expect(moveSection(['columns', 'shortcuts'], 'scan', 1)).toBe('columns');
  });
});
