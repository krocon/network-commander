import { Messages } from '../../core/i18n/messages.de';

/** The sections of the settings page, in the order of the navigation on the left. */
export const SETTINGS_SECTIONS = [
  'scan',
  'columns',
  'appearance',
  'shortcuts',
  'installation',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** One searchable entry of the settings page: the template shows it when its id is visible. */
export interface SettingsItem {
  readonly id: string;
  readonly section: SettingsSection;
  /** Everything the entry shows (label, note, values), searched by the filter. */
  readonly text: string;
}

/** Texts the page shows besides the messages: columns, shortcuts, current values. */
export interface SettingsFacts {
  readonly columns: readonly { readonly property: string; readonly label: string }[];
  readonly shortcuts: readonly {
    readonly id: string;
    readonly label: string;
    readonly key: string;
  }[];
  readonly learned: readonly number[];
  readonly languages: readonly string[];
  readonly schemeName: string;
  readonly installation: readonly string[];
}

export function sectionTitle(section: SettingsSection, m: Messages): string {
  const s = m.settings;
  return {
    scan: s.scan,
    columns: s.columns,
    appearance: s.appearance,
    shortcuts: s.shortcuts,
    installation: s.installation,
  }[section];
}

/** All entries of the page; the section title is part of every entry's text. */
export function settingsItems(m: Messages, facts: SettingsFacts): SettingsItem[] {
  const s = m.settings;
  const items: SettingsItem[] = [];
  const add = (id: string, section: SettingsSection, ...texts: string[]) =>
    items.push({
      id,
      section,
      text: [sectionTitle(section, m), ...texts].join(' '),
    });

  add('scanOnStart', 'scan', s.scanOnStart);
  add('scanPorts', 'scan', s.scanPorts);
  add('learned', 'scan', s.learned, s.learnedNote, s.forget, facts.learned.join(' '));
  add('scanNote', 'scan', s.scanNote);

  add('hideEmpty', 'columns', s.columnsTitle, s.hideEmpty);
  for (const column of facts.columns) {
    add(`column:${column.property}`, 'columns', s.columnsTitle, column.label);
  }

  add('language', 'appearance', s.language, ...facts.languages);
  add('colorScheme', 'appearance', s.colorScheme, s.chooseScheme, facts.schemeName);
  add('followSystem', 'appearance', s.colorScheme, s.followSystem);

  for (const shortcut of facts.shortcuts) {
    add(`shortcut:${shortcut.id}`, 'shortcuts', shortcut.label, shortcut.key);
  }

  add(
    'installation',
    'installation',
    s.version,
    s.system,
    s.settingsFile,
    s.stored,
    ...facts.installation,
  );
  return items;
}

/** Lower case without accents, so „Geräte“ matches „gerate“ and „GERÄTE“. */
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

/** `word` occurs in `text` at the start of a word: „port“ finds „Ports“, not „Export“. */
export function startsWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (at === 0 || !WORD_CHAR.test(text[at - 1])) return true;
  }
  return false;
}

/**
 * The ids of the entries in which every word of the query starts a word; `null` for an empty
 * query, which shows everything.
 */
export function matchingItems(items: readonly SettingsItem[], query: string): Set<string> | null {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const hits = new Set<string>();
  for (const item of items) {
    const text = normalize(item.text);
    if (words.every((word) => startsWord(text, word))) hits.add(item.id);
  }
  return hits;
}

/** Number of hits per section; sections without hits are missing. */
export function hitsPerSection(
  items: readonly SettingsItem[],
  hits: ReadonlySet<string>,
): Map<SettingsSection, number> {
  const counts = new Map<SettingsSection, number>();
  for (const item of items) {
    if (hits.has(item.id)) counts.set(item.section, (counts.get(item.section) ?? 0) + 1);
  }
  return counts;
}

/** The neighbour of a section in the navigation (arrow keys); stays at the ends. */
export function moveSection(
  sections: readonly SettingsSection[],
  current: SettingsSection,
  step: number,
): SettingsSection {
  const index = sections.indexOf(current);
  if (index < 0) return sections[0] ?? current;
  return sections[Math.min(sections.length - 1, Math.max(0, index + step))];
}
